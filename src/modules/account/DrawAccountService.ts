import { DrawAccountRule, DrawCountAccount, DrawSourceRule, UserContext } from '../../types';
import { DrawSource } from '../../types/enums';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, now, todayStr, generateId } from '../../common/utils';
import { ErrorCodes, throwAppError } from '../../types/errors';
import { logger } from '../../config/logger';
import { withLock } from '../../common/lock';

export class DrawAccountService {
  async getAccount(userId: string, activityId: string): Promise<DrawCountAccount> {
    const key = RedisKey.account(userId, activityId);
    const data = await redis.get(key);
    if (data) {
      return safeJsonParse<DrawCountAccount>(data, this.createEmptyAccount(userId, activityId));
    }
    return this.createEmptyAccount(userId, activityId);
  }

  async saveAccount(account: DrawCountAccount): Promise<void> {
    const key = RedisKey.account(account.userId, account.activityId);
    await redis.set(key, JSON.stringify(account));
  }

  private createEmptyAccount(userId: string, activityId: string): DrawCountAccount {
    return {
      userId,
      activityId,
      totalDraws: 0,
      totalWins: 0,
      consecutiveNotWins: 0,
      consecutiveWins: 0,
      sourceBalances: {
        [DrawSource.DAILY_FREE]: 0,
        [DrawSource.TASK]: 0,
        [DrawSource.CONSUME]: 0,
        [DrawSource.POINTS_EXCHANGE]: 0,
      },
      dailyStats: {
        date: todayStr(),
        draws: 0,
        wins: 0,
        freeDrawsUsed: 0,
      },
    };
  }

  private resetDailyStatsIfNeeded(account: DrawCountAccount): DrawCountAccount {
    const today = todayStr();
    if (account.dailyStats.date !== today) {
      account.dailyStats = {
        date: today,
        draws: 0,
        wins: 0,
        freeDrawsUsed: 0,
      };
    }
    return account;
  }

  async getSourceRule(accountRule: DrawAccountRule, source: DrawSource): Promise<DrawSourceRule | undefined> {
    return accountRule.sourceRules.find((r) => r.source === source);
  }

  async grantDailyFreeIfNeeded(
    account: DrawCountAccount,
    accountRule: DrawAccountRule
  ): Promise<DrawCountAccount> {
    const freeRule = accountRule.sourceRules.find((r) => r.source === DrawSource.DAILY_FREE);
    if (!freeRule || !freeRule.enabled || !freeRule.dailyFree) {
      return account;
    }

    const today = todayStr();
    const freeKey = RedisKey.dailyFree(account.userId, account.activityId, today);
    const granted = await redis.get(freeKey);

    if (!granted) {
      const dailyCount = freeRule.dailyFree.count;
      account.sourceBalances[DrawSource.DAILY_FREE] = dailyCount;
      await redis.setex(freeKey, 86400 + 3600, '1');
      logger.debug(`Daily free draws granted: userId=${account.userId}, activity=${account.activityId}, count=${dailyCount}`);
    }

    return account;
  }

  async grantDrawCount(
    userId: string,
    activityId: string,
    source: DrawSource,
    count: number,
    reason?: string
  ): Promise<DrawCountAccount> {
    if (count <= 0) {
      throwAppError(ErrorCodes.PARAM_INVALID, { count });
    }

    return withLock(RedisKey.accountLock(userId, activityId), async () => {
      let account = await this.getAccount(userId, activityId);
      account = this.resetDailyStatsIfNeeded(account);

      account.sourceBalances[source] = (account.sourceBalances[source] || 0) + count;
      await this.saveAccount(account);

      logger.info(`Draw count granted: userId=${userId}, activity=${activityId}, source=${source}, count=${count}, reason=${reason}`);
      return account;
    });
  }

  async getAvailableCount(
    userId: string,
    activityId: string,
    accountRule: DrawAccountRule,
    source: DrawSource
  ): Promise<number> {
    let account = await this.getAccount(userId, activityId);
    account = this.resetDailyStatsIfNeeded(account);
    account = await this.grantDailyFreeIfNeeded(account, accountRule);

    return account.sourceBalances[source] || 0;
  }

  async getAllAvailableCounts(
    userId: string,
    activityId: string,
    accountRule: DrawAccountRule
  ): Promise<Record<DrawSource, number>> {
    let account = await this.getAccount(userId, activityId);
    account = this.resetDailyStatsIfNeeded(account);
    account = await this.grantDailyFreeIfNeeded(account, accountRule);
    return account.sourceBalances;
  }

  async checkAndDeductCount(
    userId: string,
    activityId: string,
    accountRule: DrawAccountRule,
    source: DrawSource,
    count = 1
  ): Promise<{ account: DrawCountAccount; deducted: boolean }> {
    return withLock(RedisKey.accountLock(userId, activityId), async () => {
      let account = await this.getAccount(userId, activityId);
      account = this.resetDailyStatsIfNeeded(account);
      account = await this.grantDailyFreeIfNeeded(account, accountRule);

      const sourceRule = await this.getSourceRule(accountRule, source);
      if (!sourceRule || !sourceRule.enabled) {
        throwAppError(ErrorCodes.PARAM_INVALID, { source, message: '抽奖来源未启用' });
      }

      const available = account.sourceBalances[source] || 0;
      if (available < count) {
        throwAppError(ErrorCodes.INSUFFICIENT_DRAW_COUNT, {
          source,
          available,
          required: count,
        });
      }

      if (accountRule.maxDailyDraws !== undefined) {
        if (account.dailyStats.draws + count > accountRule.maxDailyDraws) {
          throwAppError(ErrorCodes.DAILY_LIMIT_EXCEEDED, {
            dailyLimit: accountRule.maxDailyDraws,
            used: account.dailyStats.draws,
          });
        }
      }

      if (accountRule.maxTotalDraws !== undefined) {
        if (account.totalDraws + count > accountRule.maxTotalDraws) {
          throwAppError(ErrorCodes.TOTAL_LIMIT_EXCEEDED, {
            totalLimit: accountRule.maxTotalDraws,
            used: account.totalDraws,
          });
        }
      }

      account.sourceBalances[source] = available - count;
      account.totalDraws += count;
      account.dailyStats.draws += count;

      if (source === DrawSource.DAILY_FREE) {
        account.dailyStats.freeDrawsUsed += count;
      }

      await this.saveAccount(account);

      logger.debug(`Draw count deducted: userId=${userId}, activity=${activityId}, source=${source}, count=${count}`);
      return { account, deducted: true };
    });
  }

  async recordDrawResult(
    userId: string,
    activityId: string,
    isWon: boolean
  ): Promise<DrawCountAccount> {
    return withLock(RedisKey.accountLock(userId, activityId), async () => {
      let account = await this.getAccount(userId, activityId);
      account = this.resetDailyStatsIfNeeded(account);

      if (isWon) {
        account.totalWins += 1;
        account.consecutiveWins += 1;
        account.consecutiveNotWins = 0;
        account.dailyStats.wins += 1;
      } else {
        account.consecutiveNotWins += 1;
        account.consecutiveWins = 0;
      }

      account.lastDrawTime = now();
      await this.saveAccount(account);

      return account;
    });
  }

  async revertDeduction(
    userId: string,
    activityId: string,
    source: DrawSource,
    count = 1
  ): Promise<DrawCountAccount> {
    return withLock(RedisKey.accountLock(userId, activityId), async () => {
      let account = await this.getAccount(userId, activityId);
      account = this.resetDailyStatsIfNeeded(account);

      account.sourceBalances[source] = (account.sourceBalances[source] || 0) + count;
      account.totalDraws = Math.max(0, account.totalDraws - count);
      account.dailyStats.draws = Math.max(0, account.dailyStats.draws - count);

      if (source === DrawSource.DAILY_FREE) {
        account.dailyStats.freeDrawsUsed = Math.max(0, account.dailyStats.freeDrawsUsed - count);
      }

      await this.saveAccount(account);

      logger.info(`Draw deduction reverted: userId=${userId}, activity=${activityId}, source=${source}, count=${count}`);
      return account;
    });
  }

  async getDailyDrawCount(userId: string, activityId: string): Promise<number> {
    const key = RedisKey.userDrawCount(userId, activityId, todayStr());
    const val = await redis.get(key);
    return val ? parseInt(val, 10) : 0;
  }

  async getDailyWinCount(userId: string, activityId: string): Promise<number> {
    const key = RedisKey.userWinCount(userId, activityId, todayStr());
    const val = await redis.get(key);
    return val ? parseInt(val, 10) : 0;
  }
}

export const drawAccountService = new DrawAccountService();
