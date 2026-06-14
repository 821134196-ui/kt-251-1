export class RedisKey {
  private static readonly PREFIX = 'lotto';

  static activity(activityId: string): string {
    return `${RedisKey.PREFIX}:activity:${activityId}`;
  }

  static activityList(): string {
    return `${RedisKey.PREFIX}:activity:list`;
  }

  static prizePool(poolId: string): string {
    return `${RedisKey.PREFIX}:pool:${poolId}`;
  }

  static prizeStock(poolId: string, prizeId: string): string {
    return `${RedisKey.PREFIX}:stock:${poolId}:${prizeId}`;
  }

  static prizeStockLock(poolId: string, prizeId: string): string {
    return `${RedisKey.PREFIX}:stock:lock:${poolId}:${prizeId}`;
  }

  static timeSlotStock(poolId: string, slotId: string, prizeId: string): string {
    return `${RedisKey.PREFIX}:stock:slot:${poolId}:${slotId}:${prizeId}`;
  }

  static account(userId: string, activityId: string): string {
    return `${RedisKey.PREFIX}:account:${userId}:${activityId}`;
  }

  static accountLock(userId: string, activityId: string): string {
    return `${RedisKey.PREFIX}:account:lock:${userId}:${activityId}`;
  }

  static dailyFree(userId: string, activityId: string, date: string): string {
    return `${RedisKey.PREFIX}:daily:free:${userId}:${activityId}:${date}`;
  }

  static riskRule(ruleId: string): string {
    return `${RedisKey.PREFIX}:risk:${ruleId}`;
  }

  static blacklist(type: string, value: string): string {
    return `${RedisKey.PREFIX}:blacklist:${type}:${value}`;
  }

  static freqUser(userId: string, activityId: string, window: string): string {
    return `${RedisKey.PREFIX}:freq:user:${userId}:${activityId}:${window}`;
  }

  static freqDevice(deviceId: string, activityId: string, window: string): string {
    return `${RedisKey.PREFIX}:freq:device:${deviceId}:${activityId}:${window}`;
  }

  static freqIp(ip: string, activityId: string, window: string): string {
    return `${RedisKey.PREFIX}:freq:ip:${ip}:${activityId}:${window}`;
  }

  static idempotent(idempotentKey: string): string {
    return `${RedisKey.PREFIX}:idem:${idempotentKey}`;
  }

  static drawRecord(drawId: string): string {
    return `${RedisKey.PREFIX}:draw:${drawId}`;
  }

  static drawRecordByUser(userId: string, activityId: string): string {
    return `${RedisKey.PREFIX}:draw:user:${userId}:${activityId}`;
  }

  static drawRecordByActivity(activityId: string): string {
    return `${RedisKey.PREFIX}:draw:activity:${activityId}`;
  }

  static deliveryTask(taskId: string): string {
    return `${RedisKey.PREFIX}:delivery:${taskId}`;
  }

  static deliveryTaskQueue(): string {
    return `${RedisKey.PREFIX}:delivery:queue`;
  }

  static broadcast(activityId: string): string {
    return `${RedisKey.PREFIX}:broadcast:${activityId}`;
  }

  static dashboard(activityId: string, date: string): string {
    return `${RedisKey.PREFIX}:dashboard:${activityId}:${date}`;
  }

  static globalLock(key: string): string {
    return `${RedisKey.PREFIX}:lock:${key}`;
  }

  static userDrawCount(userId: string, activityId: string, date: string): string {
    return `${RedisKey.PREFIX}:user:daily:draws:${userId}:${activityId}:${date}`;
  }

  static userWinCount(userId: string, activityId: string, date: string): string {
    return `${RedisKey.PREFIX}:user:daily:wins:${userId}:${activityId}:${date}`;
  }
}
