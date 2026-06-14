import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware';
import { lotteryCoreService } from '../../modules/lottery/LotteryCoreService';
import { drawAccountService } from '../../modules/account/DrawAccountService';
import { dataBroadcastService } from '../../modules/broadcast/DataBroadcastService';
import { DrawRequest, ApiResponse } from '../../types';
import { DrawSource } from '../../types/enums';
import { activityService } from '../../modules/activity/activityService';
import { ErrorCodes } from '../../types/errors';
import { generateId } from '../../common/utils';

export class LotteryController {
  static async draw(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId, drawSource, idempotentKey } = req.body;
    const ctx = req.userContext!;

    if (!activityId || !drawSource) {
      res.status(400).json({
        code: ErrorCodes.PARAM_INVALID,
        message: 'activityId and drawSource are required',
        traceId: req.traceId,
      });
      return;
    }

    const request: DrawRequest = {
      activityId,
      idempotentKey: idempotentKey || generateId('IDEM_'),
      drawSource,
      userContext: ctx,
    };

    const result = await lotteryCoreService.draw(request);

    res.json({
      code: 0,
      message: 'success',
      data: result,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async getAccountInfo(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const userId = req.userContext!.userId;

    const activity = await activityService.getActivity(activityId);
    if (!activity) {
      res.status(404).json({
        code: ErrorCodes.ACTIVITY_NOT_FOUND,
        message: 'Activity not found',
        traceId: req.traceId,
      });
      return;
    }

    const account = await drawAccountService.getAccount(userId, activityId);
    const availableCounts = await drawAccountService.getAllAvailableCounts(
      userId,
      activityId,
      activity.accountRule
    );

    res.json({
      code: 0,
      message: 'success',
      data: {
        userId,
        activityId,
        totalDraws: account.totalDraws,
        totalWins: account.totalWins,
        consecutiveNotWins: account.consecutiveNotWins,
        consecutiveWins: account.consecutiveWins,
        lastDrawTime: account.lastDrawTime,
        availableCounts,
        dailyStats: account.dailyStats,
        maxDailyDraws: activity.accountRule.maxDailyDraws,
        maxTotalDraws: activity.accountRule.maxTotalDraws,
      },
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async grantDrawCount(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const { source, count, reason } = req.body;
    const userId = req.userContext!.userId;

    if (!source || !count || count <= 0) {
      res.status(400).json({
        code: ErrorCodes.PARAM_INVALID,
        message: 'source and count(>0) are required',
        traceId: req.traceId,
      });
      return;
    }

    const account = await drawAccountService.grantDrawCount(
      userId,
      activityId,
      source as DrawSource,
      parseInt(count, 10),
      reason
    );

    res.json({
      code: 0,
      message: 'success',
      data: {
        source,
        granted: count,
        newBalance: (account.sourceBalances as Record<string, number>)[source as string] || 0,
      },
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async getDrawHistory(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const { offset = '0', limit = '20' } = req.query;
    const userId = req.userContext!.userId;

    const result = await dataBroadcastService.getUserDrawRecords(
      userId,
      activityId,
      parseInt(offset as string, 10),
      parseInt(limit as string, 10)
    );

    res.json({
      code: 0,
      message: 'success',
      data: result,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async getBroadcast(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const { limit = '20' } = req.query;

    const broadcasts = await dataBroadcastService.getBroadcasts(
      activityId,
      parseInt(limit as string, 10)
    );

    res.json({
      code: 0,
      message: 'success',
      data: broadcasts,
      traceId: req.traceId,
    } as ApiResponse);
  }
}
