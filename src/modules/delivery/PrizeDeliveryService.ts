import { DeliveryTask, DrawRecord } from '../../types';
import { PrizeType, DeliveryStatus, DrawStatus } from '../../types/enums';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, now, generateDeliveryTaskId } from '../../common/utils';
import { logger } from '../../config/logger';

export interface DeliveryResult {
  success: boolean;
  externalId?: string;
  errorMessage?: string;
  rawResponse?: unknown;
}

export interface DeliveryPlugin {
  type: PrizeType;
  name: string;
  deliver: (
    userId: string,
    prizeId: string,
    payload: Record<string, unknown>,
    opts?: Record<string, unknown>
  ) => Promise<DeliveryResult>;
  compensate?: (
    userId: string,
    originalPayload: Record<string, unknown>,
    error: string,
    opts?: Record<string, unknown>
  ) => Promise<DeliveryResult>;
}

class CouponDeliveryPlugin implements DeliveryPlugin {
  readonly type = PrizeType.COUPON;
  readonly name = 'CouponDelivery';

  async deliver(
    userId: string,
    prizeId: string,
    payload: Record<string, unknown>
  ): Promise<DeliveryResult> {
    logger.info(`[CouponDeliver] Delivering coupon: userId=${userId}, prizeId=${prizeId}, template=${payload.couponTemplateId}`);
    return {
      success: true,
      externalId: `CPN_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      rawResponse: { issued: true, templateId: payload.couponTemplateId },
    };
  }

  async compensate(
    userId: string,
    originalPayload: Record<string, unknown>,
    error: string
  ): Promise<DeliveryResult> {
    logger.warn(`[CouponDeliver] Compensating with points: userId=${userId}, error=${error}`);
    const points = Number(originalPayload.pointsAmount || 100);
    return {
      success: true,
      externalId: `COMP_POINTS_${Date.now()}`,
      rawResponse: { compensated: true, points, reason: error },
    };
  }
}

class PointsDeliveryPlugin implements DeliveryPlugin {
  readonly type = PrizeType.POINTS;
  readonly name = 'PointsDelivery';

  async deliver(
    userId: string,
    prizeId: string,
    payload: Record<string, unknown>
  ): Promise<DeliveryResult> {
    const amount = Number(payload.pointsAmount || 0);
    logger.info(`[PointsDeliver] Delivering points: userId=${userId}, prizeId=${prizeId}, amount=${amount}`);
    return {
      success: true,
      externalId: `PTS_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      rawResponse: { balance: 10000 + amount, added: amount },
    };
  }
}

class PhysicalDeliveryPlugin implements DeliveryPlugin {
  readonly type = PrizeType.PHYSICAL;
  readonly name = 'PhysicalDelivery';

  async deliver(
    userId: string,
    prizeId: string,
    payload: Record<string, unknown>
  ): Promise<DeliveryResult> {
    logger.info(`[PhysicalDeliver] Creating physical delivery order: userId=${userId}, prizeId=${prizeId}, payload=${JSON.stringify(payload)}`);
    return {
      success: true,
      externalId: `PHY_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      rawResponse: {
        orderId: `ORD_${Date.now()}`,
        status: 'PENDING_SHIPMENT',
        addressRequired: true,
      },
    };
  }
}

class ConsolationDeliveryPlugin implements DeliveryPlugin {
  readonly type = PrizeType.CONSOLATION;
  readonly name = 'ConsolationDelivery';

  async deliver(
    userId: string,
    prizeId: string,
    payload: Record<string, unknown>
  ): Promise<DeliveryResult> {
    const fallback = payload.fallbackValue as number;
    logger.info(`[ConsolationDeliver] Delivering consolation: userId=${userId}, prizeId=${prizeId}, points=${fallback}`);
    return {
      success: true,
      externalId: `CONS_${Date.now()}`,
      rawResponse: { points: fallback, reason: 'consolation' },
    };
  }
}

export class DeliveryPluginRegistry {
  private plugins: Map<PrizeType, DeliveryPlugin> = new Map();

  constructor() {
    this.register(new CouponDeliveryPlugin());
    this.register(new PointsDeliveryPlugin());
    this.register(new PhysicalDeliveryPlugin());
    this.register(new ConsolationDeliveryPlugin());
  }

  register(plugin: DeliveryPlugin): void {
    this.plugins.set(plugin.type, plugin);
    logger.info(`Delivery plugin registered: ${plugin.name} for type ${plugin.type}`);
  }

  get(type: PrizeType): DeliveryPlugin | undefined {
    return this.plugins.get(type);
  }

  has(type: PrizeType): boolean {
    return this.plugins.has(type);
  }

  getAllTypes(): PrizeType[] {
    return Array.from(this.plugins.keys());
  }
}

export const deliveryPluginRegistry = new DeliveryPluginRegistry();

export class PrizeDeliveryService {
  async createDeliveryTask(
    drawRecord: DrawRecord,
    opts?: Record<string, unknown>
  ): Promise<DeliveryTask> {
    const task: DeliveryTask = {
      taskId: generateDeliveryTaskId(),
      drawId: drawRecord.drawId,
      userId: drawRecord.userId,
      prizeId: drawRecord.prizeId!,
      prizeType: drawRecord.prizeType!,
      status: DeliveryStatus.PENDING,
      retryCount: 0,
      maxRetryCount: 3,
      deliveryPayload: {
        prizeName: drawRecord.prizeName,
        prizeLevel: drawRecord.prizeLevel,
        couponTemplateId: opts?.couponTemplateId,
        pointsAmount: opts?.pointsAmount,
        ...opts,
      },
      createdAt: now(),
      updatedAt: now(),
    };

    await redis.set(RedisKey.deliveryTask(task.taskId), JSON.stringify(task));
    await redis.rpush(RedisKey.deliveryTaskQueue(), task.taskId);

    logger.info(`Delivery task created: ${task.taskId} for draw ${drawRecord.drawId}`);
    return task;
  }

  async saveTask(task: DeliveryTask): Promise<void> {
    task.updatedAt = now();
    await redis.set(RedisKey.deliveryTask(task.taskId), JSON.stringify(task));
  }

  async getTask(taskId: string): Promise<DeliveryTask | null> {
    const data = await redis.get(RedisKey.deliveryTask(taskId));
    return safeJsonParse<DeliveryTask | null>(data, null);
  }

  async executeDelivery(task: DeliveryTask): Promise<{ task: DeliveryTask; result: DeliveryResult }> {
    const plugin = deliveryPluginRegistry.get(task.prizeType);
    if (!plugin) {
      const error = `No delivery plugin for prize type: ${task.prizeType}`;
      logger.error(error);
      task.status = DeliveryStatus.FAILED;
      task.errorMessage = error;
      await this.saveTask(task);
      return { task, result: { success: false, errorMessage: error } };
    }

    task.status = DeliveryStatus.PROCESSING;
    task.retryCount += 1;
    await this.saveTask(task);

    try {
      const result = await plugin.deliver(
        task.userId,
        task.prizeId,
        task.deliveryPayload
      );

      if (result.success) {
        task.status = DeliveryStatus.SUCCESS;
        task.deliveryResult = {
          externalId: result.externalId,
          rawResponse: result.rawResponse,
          deliveredAt: now(),
        };
      } else {
        task.status = task.retryCount >= task.maxRetryCount ? DeliveryStatus.FAILED : DeliveryStatus.PENDING;
        task.errorMessage = result.errorMessage || 'Delivery failed';
        task.nextRetryTime = now() + 60000 * Math.pow(2, task.retryCount);
      }

      await this.saveTask(task);
      logger.info(
        `Delivery task ${task.taskId} executed: status=${task.status}, attempt=${task.retryCount}`
      );
      return { task, result };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      task.errorMessage = errorMessage;
      task.status = task.retryCount >= task.maxRetryCount ? DeliveryStatus.FAILED : DeliveryStatus.PENDING;
      task.nextRetryTime = now() + 60000 * Math.pow(2, task.retryCount);
      await this.saveTask(task);

      logger.error(`Delivery task ${task.taskId} failed with exception:`, err);
      return { task, result: { success: false, errorMessage } };
    }
  }

  async executeCompensation(
    task: DeliveryTask,
    fallbackType: PrizeType,
    fallbackValue: number
  ): Promise<{ task: DeliveryTask; result: DeliveryResult }> {
    const plugin = deliveryPluginRegistry.get(task.prizeType);
    const fallbackPlugin = deliveryPluginRegistry.get(fallbackType);

    let result: DeliveryResult;

    if (plugin?.compensate) {
      result = await plugin.compensate(task.userId, task.deliveryPayload, task.errorMessage || '');
    } else if (fallbackPlugin) {
      result = await fallbackPlugin.deliver(
        task.userId,
        `comp_${task.prizeId}`,
        {
          ...task.deliveryPayload,
          pointsAmount: fallbackValue,
          fallbackValue,
          fallbackType,
        }
      );
    } else {
      result = { success: false, errorMessage: 'No compensation plugin available' };
    }

    if (result.success) {
      task.status = DeliveryStatus.COMPENSATED;
      task.deliveryResult = {
        ...task.deliveryResult,
        compensation: result,
        compensatedAt: now(),
        fallbackType,
        fallbackValue,
      };
      await this.saveTask(task);
    }

    logger.info(
      `Compensation for task ${task.taskId}: success=${result.success}, fallback=${fallbackType}`
    );
    return { task, result };
  }

  async processPendingTasks(limit = 10): Promise<number> {
    const taskIds = await redis.lrange(RedisKey.deliveryTaskQueue(), 0, limit - 1);
    let processed = 0;

    for (const taskId of taskIds) {
      const task = await this.getTask(taskId);
      if (!task) {
        await redis.lpop(RedisKey.deliveryTaskQueue());
        continue;
      }

      if (task.status === DeliveryStatus.SUCCESS || task.status === DeliveryStatus.COMPENSATED) {
        await redis.lpop(RedisKey.deliveryTaskQueue());
        continue;
      }

      if (task.nextRetryTime && task.nextRetryTime > now()) {
        continue;
      }

      const { task: updatedTask } = await this.executeDelivery(task);

      if (updatedTask.status === DeliveryStatus.FAILED) {
        logger.warn(`Task ${taskId} failed permanently, consider manual intervention`);
      }

      if (updatedTask.status === DeliveryStatus.SUCCESS || updatedTask.status === DeliveryStatus.COMPENSATED) {
        await redis.lpop(RedisKey.deliveryTaskQueue());
      }

      processed++;
    }

    return processed;
  }

  async deliverConsolation(
    drawRecord: DrawRecord,
    fallbackType: PrizeType,
    fallbackValue: number
  ): Promise<DeliveryTask> {
    const task: DeliveryTask = {
      taskId: generateDeliveryTaskId(),
      drawId: drawRecord.drawId,
      userId: drawRecord.userId,
      prizeId: 'consolation',
      prizeType: PrizeType.CONSOLATION,
      status: DeliveryStatus.PENDING,
      retryCount: 0,
      maxRetryCount: 2,
      deliveryPayload: {
        originalDrawId: drawRecord.drawId,
        originalPrizeId: drawRecord.prizeId,
        fallbackType,
        fallbackValue,
        pointsAmount: fallbackValue,
      },
      createdAt: now(),
      updatedAt: now(),
    };

    await redis.set(RedisKey.deliveryTask(task.taskId), JSON.stringify(task));
    const { task: resultTask } = await this.executeDelivery(task);
    return resultTask;
  }
}

export const prizeDeliveryService = new PrizeDeliveryService();
