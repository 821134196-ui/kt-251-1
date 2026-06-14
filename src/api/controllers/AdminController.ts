import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware';
import { dataBroadcastService } from '../../modules/broadcast/DataBroadcastService';
import { riskControlService } from '../../modules/risk/RiskControlService';
import { prizeDeliveryService } from '../../modules/delivery/PrizeDeliveryService';
import { ApiResponse } from '../../types';
import { ErrorCodes } from '../../types/errors';

export class AdminController {
  static async getDashboard(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const { date, startDate, endDate } = req.query;

    let data;
    if (startDate && endDate) {
      data = await dataBroadcastService.getDashboardRange(
        activityId,
        startDate as string,
        endDate as string
      );
    } else {
      data = await dataBroadcastService.getDashboard(activityId, date as string);
    }

    res.json({
      code: 0,
      message: 'success',
      data,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async getActivityDrawRecords(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const { offset = '0', limit = '50' } = req.query;

    const result = await dataBroadcastService.getActivityDrawRecords(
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

  static async getPendingReviews(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { activityId } = req.params;
    const records = await dataBroadcastService.getPendingReviewDraws(activityId);

    res.json({
      code: 0,
      message: 'success',
      data: records,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async reviewDraw(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { drawId } = req.params;
    const { approved, remark } = req.body;
    const reviewer = req.userContext?.userId || 'system_admin';

    if (typeof approved !== 'boolean') {
      res.status(400).json({
        code: ErrorCodes.PARAM_INVALID,
        message: 'approved(boolean) is required',
        traceId: req.traceId,
      });
      return;
    }

    const record = await dataBroadcastService.reviewDraw(drawId, reviewer, approved, remark);

    if (!record) {
      res.status(404).json({
        code: ErrorCodes.ACTIVITY_NOT_FOUND,
        message: 'Draw record not found',
        traceId: req.traceId,
      });
      return;
    }

    res.json({
      code: 0,
      message: 'success',
      data: record,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async addBlacklist(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { entityType, entityValue, reason, expireSeconds } = req.body;
    const operator = req.userContext?.userId || 'system_admin';

    if (!entityType || !entityValue || !reason) {
      res.status(400).json({
        code: ErrorCodes.PARAM_INVALID,
        message: 'entityType, entityValue, reason are required',
        traceId: req.traceId,
      });
      return;
    }

    await riskControlService.addToBlacklist(
      entityType as 'user_id' | 'device_id' | 'ip',
      entityValue,
      reason,
      operator,
      expireSeconds ? parseInt(expireSeconds, 10) : undefined
    );

    res.json({
      code: 0,
      message: 'success',
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async removeBlacklist(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { entityType, entityValue } = req.params;

    await riskControlService.removeFromBlacklist(
      entityType as 'user_id' | 'device_id' | 'ip',
      entityValue
    );

    res.json({
      code: 0,
      message: 'success',
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async processDeliveryQueue(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { limit = '10' } = req.query;
    const processed = await prizeDeliveryService.processPendingTasks(
      parseInt(limit as string, 10)
    );

    res.json({
      code: 0,
      message: 'success',
      data: { processedTasks: processed },
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async createRiskRule(req: AuthenticatedRequest, res: Response): Promise<void> {
    const rule = await riskControlService.createRule(req.body);
    res.status(201).json({
      code: 0,
      message: 'success',
      data: rule,
      traceId: req.traceId,
    } as ApiResponse);
  }
}
