import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware';
import { activityService } from '../../modules/activity/activityService';
import { prizePoolService } from '../../modules/prizePool/PrizePoolService';
import { ApiResponse, PrizeConfig } from '../../types';
import { ErrorCodes } from '../../types/errors';

export class ActivityController {
  static async getActivity(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const activity = await activityService.getActivity(activityId);

    if (!activity) {
      res.status(404).json({
        code: ErrorCodes.ACTIVITY_NOT_FOUND,
        message: 'Activity not found',
        traceId: req.traceId,
      });
      return;
    }

    const pool = await prizePoolService.getPrizePool(activity.prizePoolId);
    const stocks = pool ? await prizePoolService.getAllAvailableStocks(pool) : {};

    res.json({
      code: 0,
      message: 'success',
      data: {
        activity,
        prizePool: pool ? { ...pool, prizes: pool.prizes.map((p: PrizeConfig) => ({
          ...p,
          remainingStock: stocks[p.prizeId] ?? p.remainingStock,
        })) } : null,
        stocks,
      },
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async listActivities(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { status } = req.query;
    const activities = await activityService.listActivities(status as string);

    res.json({
      code: 0,
      message: 'success',
      data: activities,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async checkEligibility(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const ctx = req.userContext!;

    const activity = await activityService.getActivity(activityId);
    if (!activity) {
      res.status(404).json({
        code: ErrorCodes.ACTIVITY_NOT_FOUND,
        message: 'Activity not found',
        traceId: req.traceId,
      });
      return;
    }

    try {
      await activityService.validateActivityBasic(activity, ctx);
      const grayPassed = activityService.checkGrayRelease(activity, ctx);
      const qualResult = activityService.checkQualification(activity, ctx);

      res.json({
        code: 0,
        message: 'success',
        data: {
          activityId,
          isActive: activityService.isActivityActive(activity),
          grayReleased: grayPassed,
          qualificationPassed: qualResult.passed,
          qualificationReasons: qualResult.reasons,
          isEligible: grayPassed && qualResult.passed,
        },
        traceId: req.traceId,
      } as ApiResponse);
    } catch (err: any) {
      res.json({
        code: err.code || ErrorCodes.SYSTEM_ERROR,
        message: err.message || 'validation failed',
        data: { isEligible: false },
        traceId: req.traceId,
      } as ApiResponse);
    }
  }

  static async createActivity(req: AuthenticatedRequest, res: Response): Promise<void> {
    const activity = await activityService.createActivity(req.body);
    res.status(201).json({
      code: 0,
      message: 'success',
      data: activity,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async updateActivity(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const activity = await activityService.updateActivity(activityId, req.body);
    res.json({
      code: 0,
      message: 'success',
      data: activity,
      traceId: req.traceId,
    } as ApiResponse);
  }
}
