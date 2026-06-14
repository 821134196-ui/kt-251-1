import {
  DrawRequest,
  DrawResult,
  DrawRecord,
  ActivityConfig,
  PrizePoolConfig,
  PrizeConfig,
  DrawCountAccount,
  UserContext,
} from '../../types';
import { DrawSource, DrawStatus, PrizeType, StockDeductMode, DeliveryStatus } from '../../types/enums';
import { activityService } from '../activity/activityService';
import { prizePoolService } from '../prizePool/PrizePoolService';
import { drawAccountService } from '../account/DrawAccountService';
import { riskControlService, RiskCheckResult } from '../risk/RiskControlService';
import { prizeDeliveryService } from '../delivery/PrizeDeliveryService';
import { dataBroadcastService } from '../broadcast/DataBroadcastService';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { generateDrawId, now, safeJsonParse } from '../../common/utils';
import { withLock } from '../../common/lock';
import { ErrorCodes, AppError, throwAppError, ErrorMessages } from '../../types/errors';
import { logger } from '../../config/logger';

interface DrawPipelineContext {
  request: DrawRequest;
  activity?: ActivityConfig;
  prizePool?: PrizePoolConfig;
  account?: DrawCountAccount;
  riskPreCheck?: RiskCheckResult;
  riskPostCheck?: RiskCheckResult;
  availableStocks?: Record<string, number>;
  currentSlotId?: string;
  pickedPrize?: PrizeConfig | null;
  isGuarantee?: boolean;
  isNotWon?: boolean;
  stockDeducted?: boolean;
  stockDeductPrizeId?: string;
  countDeducted?: boolean;
  drawRecord?: DrawRecord;
  deliveryTaskId?: string;
  rollbackSteps: Array<() => Promise<void>>;
}

export class LotteryCoreService {
  async draw(request: DrawRequest): Promise<DrawResult> {
    if (!request.activityId || !request.idempotentKey || !request.drawSource || !request.userContext?.userId) {
      throwAppError(ErrorCodes.PARAM_INVALID, { request });
    }

    return withLock(
      RedisKey.globalLock(`draw:${request.idempotentKey}`),
      async () => {
        const idemCheck = await this.checkIdempotent(request.idempotentKey);
        if (idemCheck.exists) {
          logger.info(`Idempotent hit for key ${request.idempotentKey}, drawId=${idemCheck.drawId}`);
          const record = await dataBroadcastService.getDrawRecord(idemCheck.drawId!);
          if (record) {
            return this.buildDrawResult(record, await this.refreshRemainingCounts(request.userContext.userId, request.activityId, record));
          }
        }

        const ctx: DrawPipelineContext = {
          request,
          rollbackSteps: [],
        };

        try {
          return await this.executeDrawPipeline(ctx);
        } catch (err) {
          logger.error(`Draw pipeline failed:`, err);
          await this.executeRollback(ctx);
          if (err instanceof AppError) throw err;
          throw new AppError(ErrorCodes.SYSTEM_ERROR, ErrorMessages[ErrorCodes.SYSTEM_ERROR], err instanceof Error ? err.message : err);
        }
      },
      { timeoutMs: 10000, retryTimes: 2, retryIntervalMs: 50 }
    );
  }

  private async checkIdempotent(
    key: string
  ): Promise<{ exists: boolean; drawId?: string }> {
    const data = await redis.get(RedisKey.idempotent(key));
    if (data) {
      const parsed = safeJsonParse<{ drawId: string; createdAt: number }>(data, null as any);
      if (parsed) {
        return { exists: true, drawId: parsed.drawId };
      }
    }
    return { exists: false };
  }

  private async markIdempotent(key: string, drawId: string): Promise<void> {
    await redis.setex(
      RedisKey.idempotent(key),
      86400 * 30,
      JSON.stringify({ drawId, createdAt: now() })
    );
  }

  private async executeDrawPipeline(ctx: DrawPipelineContext): Promise<DrawResult> {
    logger.info(`Starting draw pipeline: user=${ctx.request.userContext.userId}, activity=${ctx.request.activityId}`);

    await this.step1_validateActivityAndContext(ctx);
    await this.step2_riskPreCheck(ctx);
    await this.step3_deductDrawCount(ctx);
    await this.step4_pickPrize(ctx);
    await this.step5_riskPostCheck(ctx);
    await this.step6_deductStockIfNeeded(ctx);
    const drawRecord = await this.step7_createDrawRecord(ctx);
    await this.step8_updateAccountResult(ctx);
    await this.step9_markIdempotent(ctx);
    const finalRecord = await this.step10_dispatchDeliveryAndBroadcast(ctx);

    const remainingCounts = await this.refreshRemainingCounts(
      ctx.request.userContext.userId,
      ctx.request.activityId,
      finalRecord
    );

    logger.info(
      `Draw completed: drawId=${finalRecord.drawId}, won=${finalRecord.isWon}, prize=${finalRecord.prizeName || 'none'}`
    );

    return this.buildDrawResult(finalRecord, remainingCounts);
  }

  private async step1_validateActivityAndContext(ctx: DrawPipelineContext): Promise<void> {
    const activity = await activityService.getActivityOrThrow(ctx.request.activityId);
    ctx.activity = activity;

    await activityService.validateActivityBasic(activity, ctx.request.userContext);
    activityService.validateGrayRelease(activity, ctx.request.userContext);
    activityService.validateQualification(activity, ctx.request.userContext);

    const pool = await prizePoolService.getPrizePoolOrThrow(activity.prizePoolId);
    ctx.prizePool = pool;

    if (pool.stockDeductMode === StockDeductMode.TIME_SLOT) {
      const slot = prizePoolService.getCurrentTimeSlot(pool);
      if (!slot) {
        throwAppError(ErrorCodes.ACTIVITY_NOT_ONLINE, { reason: '当前无可用奖池时段' });
      }
      ctx.currentSlotId = slot.slotId;
    }

    logger.debug(`Step1 passed: activity validated, pool loaded`);
  }

  private async step2_riskPreCheck(ctx: DrawPipelineContext): Promise<void> {
    const result = await riskControlService.performPreDrawCheck(
      ctx.activity!.riskRuleId,
      ctx.request.userContext,
      ctx.request.activityId
    );
    ctx.riskPreCheck = result;

    if (!result.passed) {
      if (result.flags.includes('BLACKLISTED')) {
        throwAppError(ErrorCodes.BLACKLISTED, { reasons: result.rejectReasons });
      }
      throwAppError(ErrorCodes.RISK_FREQUENCY_EXCEEDED, {
        flags: result.flags,
        reasons: result.rejectReasons,
      });
    }

    logger.debug(`Step2 passed: risk pre-check, flags=${result.flags}`);
  }

  private async step3_deductDrawCount(ctx: DrawPipelineContext): Promise<void> {
    const { account, deducted } = await drawAccountService.checkAndDeductCount(
      ctx.request.userContext.userId,
      ctx.request.activityId,
      ctx.activity!.accountRule,
      ctx.request.drawSource,
      1
    );

    ctx.account = account;
    ctx.countDeducted = deducted;

    ctx.rollbackSteps.unshift(async () => {
      if (ctx.countDeducted) {
        await drawAccountService.revertDeduction(
          ctx.request.userContext.userId,
          ctx.request.activityId,
          ctx.request.drawSource,
          1
        );
        logger.info(`Rollback: draw count reverted`);
      }
    });

    logger.debug(`Step3 passed: count deducted, remaining=${account.sourceBalances[ctx.request.drawSource]}`);
  }

  private async step4_pickPrize(ctx: DrawPipelineContext): Promise<void> {
    ctx.availableStocks = await prizePoolService.getAllAvailableStocks(ctx.prizePool!);

    let attempt = 0;
    const maxAttempts = 3;
    let picked: { prize: PrizeConfig | null; isGuarantee: boolean; isNotWon: boolean };
    let forceGuarantee = false;

    while (attempt < maxAttempts) {
      picked = prizePoolService.pickPrize(
        ctx.prizePool!,
        ctx.availableStocks,
        ctx.account ?? null,
        forceGuarantee
      );

      if (picked.isNotWon || !picked.prize) {
        ctx.pickedPrize = null;
        ctx.isGuarantee = false;
        ctx.isNotWon = true;
        break;
      }

      const stock = ctx.availableStocks[picked.prize.prizeId] ?? 0;
      if (stock > 0) {
        ctx.pickedPrize = picked.prize;
        ctx.isGuarantee = picked.isGuarantee;
        ctx.isNotWon = false;
        break;
      }

      delete ctx.availableStocks[picked.prize.prizeId];
      attempt++;

      if (picked.isGuarantee && attempt < maxAttempts) {
        forceGuarantee = true;
      }
    }

    if (attempt >= maxAttempts && !ctx.pickedPrize) {
      ctx.isNotWon = true;
    }

    logger.debug(
      `Step4 passed: prize picked: ${ctx.pickedPrize?.prizeId || 'not won'}, guarantee=${ctx.isGuarantee}`
    );
  }

  private async step5_riskPostCheck(ctx: DrawPipelineContext): Promise<void> {
    const result = riskControlService.performPostDrawCheck(
      ctx.activity!.riskRuleId,
      ctx.pickedPrize || null,
      {
        totalDraws: ctx.account!.totalDraws,
        totalWins: ctx.account!.totalWins,
        consecutiveWins: ctx.account!.consecutiveWins,
      }
    );
    ctx.riskPostCheck = result;
    logger.debug(`Step5 passed: risk post-check, review=${result.requiresReview}, flags=${result.flags}`);
  }

  private async step6_deductStockIfNeeded(ctx: DrawPipelineContext): Promise<void> {
    if (ctx.isNotWon || !ctx.pickedPrize) {
      return;
    }

    const prize = ctx.pickedPrize;
    const deductResult = await prizePoolService.deductStock(
      ctx.prizePool!.poolId,
      prize.prizeId,
      1,
      ctx.currentSlotId
    );

    if (!deductResult.success) {
      ctx.pickedPrize = null;
      ctx.isNotWon = true;
      ctx.isGuarantee = false;
      logger.warn(`Stock deduction failed for prize ${prize.prizeId}, fallback to not-won`);
      return;
    }

    ctx.stockDeducted = true;
    ctx.stockDeductPrizeId = prize.prizeId;

    ctx.rollbackSteps.unshift(async () => {
      if (ctx.stockDeducted && ctx.stockDeductPrizeId) {
        await prizePoolService.restoreStock(
          ctx.prizePool!.poolId,
          ctx.stockDeductPrizeId,
          1,
          ctx.currentSlotId
        );
        logger.info(`Rollback: stock restored for ${ctx.stockDeductPrizeId}`);
      }
    });

    logger.debug(`Step6 passed: stock deducted, remaining=${deductResult.remaining}`);
  }

  private async step7_createDrawRecord(ctx: DrawPipelineContext): Promise<DrawRecord> {
    const allRiskFlags = [
      ...(ctx.riskPreCheck?.flags || []),
      ...(ctx.riskPostCheck?.flags || []),
    ];

    const requiresReview =
      (ctx.riskPostCheck?.requiresReview ?? false) ||
      (ctx.pickedPrize?.requiresReview ?? false);

    let status: DrawStatus;
    if (ctx.isNotWon || !ctx.pickedPrize) {
      status = DrawStatus.NOT_WON;
    } else if (requiresReview) {
      status = DrawStatus.WON_PENDING_REVIEW;
    } else {
      status = DrawStatus.WON_APPROVED;
    }

    const record: DrawRecord = {
      drawId: generateDrawId(),
      idempotentKey: ctx.request.idempotentKey,
      userId: ctx.request.userContext.userId,
      activityId: ctx.request.activityId,
      playType: ctx.activity!.playType,
      drawSource: ctx.request.drawSource,
      status,
      prizeId: ctx.pickedPrize?.prizeId,
      prizeName: ctx.pickedPrize?.prizeName,
      prizeType: ctx.pickedPrize?.prizeType,
      prizeLevel: ctx.pickedPrize?.prizeLevel,
      isWon: !!ctx.pickedPrize && !ctx.isNotWon,
      isGuarantee: ctx.isGuarantee ?? false,
      isConsolation: false,
      riskFlags: allRiskFlags,
      requiresReview,
      reviewStatus: requiresReview ? 'pending' : undefined,
      userContextSnapshot: ctx.request.userContext,
      createdAt: now(),
      updatedAt: now(),
    };

    await dataBroadcastService.saveDrawRecord(record);
    ctx.drawRecord = record;

    logger.debug(`Step7 passed: draw record created: ${record.drawId}`);
    return record;
  }

  private async step8_updateAccountResult(ctx: DrawPipelineContext): Promise<void> {
    ctx.account = await drawAccountService.recordDrawResult(
      ctx.request.userContext.userId,
      ctx.request.activityId,
      !!ctx.pickedPrize && !ctx.isNotWon
    );

    logger.debug(`Step8 passed: account stats updated`);
  }

  private async step9_markIdempotent(ctx: DrawPipelineContext): Promise<void> {
    await this.markIdempotent(ctx.request.idempotentKey, ctx.drawRecord!.drawId);
    logger.debug(`Step9 passed: idempotent marked`);
  }

  private async step10_dispatchDeliveryAndBroadcast(ctx: DrawPipelineContext): Promise<DrawRecord> {
    const record = ctx.drawRecord!;

    await dataBroadcastService.incrementUserCounter(
      ctx.request.userContext.userId,
      ctx.request.activityId,
      'draw'
    );

    let deliveryStatus: DeliveryStatus | undefined;

    if (record.isWon && ctx.pickedPrize) {
      await dataBroadcastService.incrementUserCounter(
        ctx.request.userContext.userId,
        ctx.request.activityId,
        'win'
      );

      if (!record.requiresReview) {
        const task = await prizeDeliveryService.createDeliveryTask(record, {
          couponTemplateId: ctx.pickedPrize.couponTemplateId,
          pointsAmount: ctx.pickedPrize.pointsAmount,
        });
        ctx.deliveryTaskId = task.taskId;
        deliveryStatus = task.status;

        const { task: execTask, result } = await prizeDeliveryService.executeDelivery(task);
        deliveryStatus = execTask.status;

        if (!result.success && ctx.prizePool && ctx.activity?.consolationPrize?.enabled) {
          await this.handleDeliveryFailure(ctx);
        }

        ctx.rollbackSteps.unshift(async () => {
          logger.warn(
            `Note: delivery task ${task.taskId} may need manual reconciliation due to rollback`
          );
        });
      }

      if (!record.requiresReview && record.prizeName) {
        await dataBroadcastService.addBroadcast(
          record.activityId,
          record.userId,
          record.prizeName,
          record.prizeLevel || 99,
          record.playType
        );
      }
    }

    await dataBroadcastService.updateDashboard(record.activityId, {
      drawSource: record.drawSource,
      isWon: record.isWon,
      prize: ctx.pickedPrize ?? undefined,
      isAnomaly: record.riskFlags.length > 0,
      deliveryStatus,
    });

    return record;
  }

  private async handleDeliveryFailure(ctx: DrawPipelineContext): Promise<void> {
    if (!ctx.activity?.consolationPrize?.enabled) return;
    if (!ctx.drawRecord) return;

    const consolation = ctx.activity.consolationPrize;
    const fallbackType = consolation.fallbackType;
    const fallbackValue = consolation.fallbackValue;

    logger.warn(
      `Delivery failed, issuing consolation: type=${fallbackType}, value=${fallbackValue}`
    );

    const consolationTask = await prizeDeliveryService.deliverConsolation(
      ctx.drawRecord,
      fallbackType,
      fallbackValue
    );

    await dataBroadcastService.updateDrawRecord(ctx.drawRecord.drawId, {
      isConsolation: true,
      status: DrawStatus.CONSOLATION_AWARDED,
      deliveryStatus: consolationTask.status,
      deliveryResult: {
        consolation: true,
        fallbackType,
        fallbackValue,
        taskId: consolationTask.taskId,
      },
    });
  }

  private async executeRollback(ctx: DrawPipelineContext): Promise<void> {
    logger.warn(`Executing rollback, steps=${ctx.rollbackSteps.length}`);
    for (const step of ctx.rollbackSteps) {
      try {
        await step();
      } catch (err) {
        logger.error(`Rollback step failed:`, err);
      }
    }
  }

  private async refreshRemainingCounts(
    userId: string,
    activityId: string,
    _record: DrawRecord
  ): Promise<Record<DrawSource, number>> {
    try {
      const activity = await activityService.getActivity(activityId);
      if (!activity) {
        return {
          [DrawSource.DAILY_FREE]: 0,
          [DrawSource.TASK]: 0,
          [DrawSource.CONSUME]: 0,
          [DrawSource.POINTS_EXCHANGE]: 0,
        };
      }
      return await drawAccountService.getAllAvailableCounts(userId, activityId, activity.accountRule);
    } catch (err) {
      logger.error(`Error refreshing counts:`, err);
      return {
        [DrawSource.DAILY_FREE]: 0,
        [DrawSource.TASK]: 0,
        [DrawSource.CONSUME]: 0,
        [DrawSource.POINTS_EXCHANGE]: 0,
      };
    }
  }

  private buildDrawResult(
    record: DrawRecord,
    remainingCounts: Record<DrawSource, number>
  ): DrawResult {
    return {
      drawId: record.drawId,
      isWon: record.isWon,
      isGuarantee: record.isGuarantee,
      isConsolation: record.isConsolation,
      prizeId: record.prizeId,
      prizeName: record.prizeName,
      prizeType: record.prizeType,
      prizeLevel: record.prizeLevel,
      status: record.status,
      requiresReview: record.requiresReview,
      remainingDraws: remainingCounts,
      todayDraws: 0,
      consecutiveNotWins: 0,
    };
  }
}

export const lotteryCoreService = new LotteryCoreService();
