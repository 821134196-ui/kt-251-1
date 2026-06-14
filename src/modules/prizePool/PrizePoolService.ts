import { PrizePoolConfig, PrizeConfig, TimeSlotStock, UserContext, DrawCountAccount } from '../../types';
import { StockDeductMode } from '../../types/enums';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, now, getCurrentTimeSlot, probabilityBasedPick } from '../../common/utils';
import { ErrorCodes, throwAppError } from '../../types/errors';
import { logger } from '../../config/logger';
import { withLock } from '../../common/lock';

interface StockDeductResult {
  success: boolean;
  deducted: number;
  remaining: number;
}

export class PrizePoolService {
  async createPrizePool(config: Omit<PrizePoolConfig, 'remainingStock'> & { prizes: PrizeConfig[] }): Promise<PrizePoolConfig> {
    const pool: PrizePoolConfig = {
      ...config,
      prizes: config.prizes.map((p) => ({
        ...p,
        remainingStock: p.remainingStock ?? p.totalStock,
      })),
    };

    await redis.set(RedisKey.prizePool(config.poolId), JSON.stringify(pool));

    for (const prize of pool.prizes) {
      await redis.set(RedisKey.prizeStock(config.poolId, prize.prizeId), prize.remainingStock);
    }

    if (pool.timeSlotStocks) {
      for (const slot of pool.timeSlotStocks) {
        for (const [prizeId, stock] of Object.entries(slot.stockByPrizeId)) {
          await redis.set(RedisKey.timeSlotStock(config.poolId, slot.slotId, prizeId), stock);
        }
      }
    }

    logger.info(`Prize pool created: ${config.poolId} with ${pool.prizes.length} prizes`);
    return pool;
  }

  async getPrizePool(poolId: string): Promise<PrizePoolConfig | null> {
    const data = await redis.get(RedisKey.prizePool(poolId));
    return safeJsonParse<PrizePoolConfig | null>(data, null);
  }

  async getPrizePoolOrThrow(poolId: string): Promise<PrizePoolConfig> {
    const pool = await this.getPrizePool(poolId);
    if (!pool) {
      throwAppError(ErrorCodes.ACTIVITY_NOT_FOUND, { poolId });
    }
    return pool;
  }

  async getPrizeStock(poolId: string, prizeId: string): Promise<number> {
    const val = await redis.get(RedisKey.prizeStock(poolId, prizeId));
    return val ? parseInt(val, 10) : 0;
  }

  async getTimeSlotStock(poolId: string, slotId: string, prizeId: string): Promise<number> {
    const val = await redis.get(RedisKey.timeSlotStock(poolId, slotId, prizeId));
    return val ? parseInt(val, 10) : 0;
  }

  async getAvailableStock(pool: PrizePoolConfig, prizeId: string, ts = now()): Promise<number> {
    const prize = pool.prizes.find((p) => p.prizeId === prizeId);
    if (!prize) return 0;

    const totalStock = await this.getPrizeStock(pool.poolId, prizeId);
    if (pool.stockDeductMode === StockDeductMode.TOTAL) {
      return totalStock;
    }

    if (pool.stockDeductMode === StockDeductMode.TIME_SLOT && pool.timeSlotStocks) {
      const currentSlot = getCurrentTimeSlot(pool.timeSlotStocks, ts);
      if (currentSlot) {
        const slotStock = await this.getTimeSlotStock(pool.poolId, currentSlot.slotId, prizeId);
        return Math.min(totalStock, slotStock);
      }
      return 0;
    }

    if (pool.stockDeductMode === StockDeductMode.PRIZE_LEVEL) {
      return totalStock;
    }

    return totalStock;
  }

  async getAllAvailableStocks(pool: PrizePoolConfig, ts = now()): Promise<Record<string, number>> {
    const result: Record<string, number> = {};
    for (const prize of pool.prizes) {
      result[prize.prizeId] = await this.getAvailableStock(pool, prize.prizeId, ts);
    }
    return result;
  }

  calculateDynamicProbabilities(
    pool: PrizePoolConfig,
    userAccount: DrawCountAccount | null,
    ts = now()
  ): PrizeConfig[] {
    const prizes = pool.prizes.map((p) => ({ ...p }));

    if (!pool.dynamicProbabilityRules || pool.dynamicProbabilityRules.length === 0) {
      return prizes;
    }

    for (const rule of pool.dynamicProbabilityRules) {
      const trigger = rule.triggerCondition;
      let triggered = false;

      switch (trigger.type) {
        case 'consecutive_not_won':
          if (userAccount && trigger.threshold !== undefined) {
            triggered = userAccount.consecutiveNotWins >= trigger.threshold;
          }
          break;
        case 'total_draws':
          if (userAccount && trigger.threshold !== undefined) {
            triggered = userAccount.totalDraws >= trigger.threshold;
          }
          break;
        case 'time_range':
          if (trigger.timeRange) {
            triggered = ts >= trigger.timeRange.startTime && ts <= trigger.timeRange.endTime;
          }
          break;
      }

      if (triggered) {
        for (const adj of rule.adjustments) {
          const prize = prizes.find((p) => p.prizeId === adj.prizeId);
          if (prize) {
            if (adj.fixedProbability !== undefined) {
              prize.probability = adj.fixedProbability;
            } else {
              prize.probability = prize.probability * adj.multiplier;
            }
            logger.debug(
              `Dynamic probability applied for prize ${prize.prizeId}: ${prizes.find((p) => p.prizeId === adj.prizeId)!.probability} -> ${prize.probability}`
            );
          }
        }
      }
    }

    return prizes;
  }

  checkGuaranteeTrigger(
    pool: PrizePoolConfig,
    userAccount: DrawCountAccount | null
  ): boolean {
    if (!pool.guaranteeCount || pool.guaranteeCount <= 0) return false;
    if (!userAccount) return false;
    return userAccount.consecutiveNotWins >= pool.guaranteeCount;
  }

  async deductStock(
    poolId: string,
    prizeId: string,
    quantity = 1,
    slotId?: string
  ): Promise<StockDeductResult> {
    const deductScript = `
      local stock_key = KEYS[1]
      local quantity = tonumber(ARGV[1])
      local current = tonumber(redis.call("get", stock_key) or "0")
      
      if current >= quantity then
        local new_val = current - quantity
        redis.call("set", stock_key, new_val)
        return {1, new_val}
      else
        return {0, current}
      end
    `;

    return withLock(RedisKey.prizeStockLock(poolId, prizeId), async () => {
      const stockKey = slotId
        ? RedisKey.timeSlotStock(poolId, slotId, prizeId)
        : RedisKey.prizeStock(poolId, prizeId);

      const result = await redis.eval(deductScript, 1, stockKey, quantity.toString());
      const [success, remaining] = result as [number, number];

      if (success === 1 && slotId) {
        const totalResult = (await redis.eval(deductScript, 1, RedisKey.prizeStock(poolId, prizeId), quantity.toString())) as [number, number];
        if (totalResult[0] === 0) {
          const revertScript = `
            local stock_key = KEYS[1]
            local quantity = tonumber(ARGV[1])
            local current = tonumber(redis.call("get", stock_key) or "0")
            redis.call("set", stock_key, current + quantity)
            return current + quantity
          `;
          await redis.eval(revertScript, 1, stockKey, quantity.toString());
          return { success: false, deducted: 0, remaining: 0 };
        }
      }

      return {
        success: success === 1,
        deducted: success === 1 ? quantity : 0,
        remaining,
      };
    }, { retryTimes: 5, retryIntervalMs: 20 });
  }

  async restoreStock(
    poolId: string,
    prizeId: string,
    quantity = 1,
    slotId?: string
  ): Promise<void> {
    const restoreScript = `
      local stock_key = KEYS[1]
      local quantity = tonumber(ARGV[1])
      local current = tonumber(redis.call("get", stock_key) or "0")
      redis.call("set", stock_key, current + quantity)
      return current + quantity
    `;

    const stockKey = slotId
      ? RedisKey.timeSlotStock(poolId, slotId, prizeId)
      : RedisKey.prizeStock(poolId, prizeId);

    await redis.eval(restoreScript, 1, stockKey, quantity.toString());

    if (slotId) {
      await redis.eval(restoreScript, 1, RedisKey.prizeStock(poolId, prizeId), quantity.toString());
    }

    logger.info(`Stock restored: pool=${poolId}, prize=${prizeId}, qty=${quantity}`);
  }

  pickPrize(
    pool: PrizePoolConfig,
    availableStocks: Record<string, number>,
    userAccount: DrawCountAccount | null,
    forceGuarantee = false
  ): { prize: PrizeConfig | null; isGuarantee: boolean; isNotWon: boolean } {
    const dynamicPrizes = this.calculateDynamicProbabilities(pool, userAccount);
    const triggerGuarantee = forceGuarantee || this.checkGuaranteeTrigger(pool, userAccount);

    let prizePool = dynamicPrizes.map((p) => ({
      ...p,
      remainingStock: availableStocks[p.prizeId] ?? p.remainingStock,
    }));

    if (triggerGuarantee && pool.guaranteePrizeIds && pool.guaranteePrizeIds.length > 0) {
      const guaranteePrizes = prizePool.filter(
        (p) => pool.guaranteePrizeIds!.includes(p.prizeId) && (availableStocks[p.prizeId] ?? 0) > 0
      );

      if (guaranteePrizes.length > 0) {
        const totalProb = guaranteePrizes.reduce((s, p) => s + p.probability, 0);
        const normalizedPrizes = guaranteePrizes.map((p) => ({
          ...p,
          probability: totalProb > 0 ? (p.probability / totalProb) * 100 : 100 / guaranteePrizes.length,
        }));

        const { item } = probabilityBasedPick(normalizedPrizes, 0);
        logger.debug(`Guarantee prize picked: ${item?.prizeId ?? 'none'}`);
        return {
          prize: item || null,
          isGuarantee: !!item,
          isNotWon: !item,
        };
      }
    }

    const { item, isNotWon } = probabilityBasedPick(prizePool, pool.notWonProbability ?? 0);
    return {
      prize: item || null,
      isGuarantee: false,
      isNotWon,
    };
  }

  getCurrentTimeSlot(pool: PrizePoolConfig, ts = now()): TimeSlotStock | undefined {
    if (!pool.timeSlotStocks) return undefined;
    return getCurrentTimeSlot(pool.timeSlotStocks, ts);
  }

  async getPrizeById(pool: PrizePoolConfig, prizeId: string): Promise<PrizeConfig | undefined> {
    return pool.prizes.find((p) => p.prizeId === prizeId);
  }
}

export const prizePoolService = new PrizePoolService();
