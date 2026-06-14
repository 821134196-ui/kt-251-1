import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware';
import { prizePoolService } from '../../modules/prizePool/PrizePoolService';
import { ApiResponse, PrizeConfig } from '../../types';
import { ErrorCodes } from '../../types/errors';

export class PrizePoolController {
  static async getPrizePool(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { poolId } = req.params;
    const pool = await prizePoolService.getPrizePool(poolId);

    if (!pool) {
      res.status(404).json({
        code: ErrorCodes.ACTIVITY_NOT_FOUND,
        message: 'Prize pool not found',
        traceId: req.traceId,
      });
      return;
    }

    const stocks = await prizePoolService.getAllAvailableStocks(pool);

    res.json({
      code: 0,
      message: 'success',
      data: {
        ...pool,
        prizes: pool.prizes.map((p: PrizeConfig) => ({
          ...p,
          remainingStock: stocks[p.prizeId] ?? p.remainingStock,
        })),
      },
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async createPrizePool(req: AuthenticatedRequest, res: Response): Promise<void> {
    const pool = await prizePoolService.createPrizePool(req.body);
    res.status(201).json({
      code: 0,
      message: 'success',
      data: pool,
      traceId: req.traceId,
    } as ApiResponse);
  }

  static async getStock(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { poolId, prizeId } = req.params;
    const stock = await prizePoolService.getPrizeStock(poolId, prizeId);

    res.json({
      code: 0,
      message: 'success',
      data: { poolId, prizeId, remainingStock: stock },
      traceId: req.traceId,
    } as ApiResponse);
  }
}
