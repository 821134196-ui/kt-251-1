import { redis } from '../config/redis';
import { logger } from '../config/logger';
import { sleep, now } from './utils';
import { ErrorCodes, throwAppError } from '../types/errors';

export interface LockOptions {
  timeoutMs?: number;
  retryTimes?: number;
  retryIntervalMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_RETRY_TIMES = 3;
const DEFAULT_RETRY_INTERVAL_MS = 100;

export class DistributedLock {
  private readonly lockKey: string;
  private readonly lockValue: string;
  private locked = false;

  constructor(lockKey: string, lockValue?: string) {
    this.lockKey = lockKey;
    this.lockValue = lockValue || `${process.pid}-${now()}-${Math.random().toString(36).slice(2)}`;
  }

  async acquire(options: LockOptions = {}): Promise<boolean> {
    const {
      timeoutMs = DEFAULT_TIMEOUT_MS,
      retryTimes = DEFAULT_RETRY_TIMES,
      retryIntervalMs = DEFAULT_RETRY_INTERVAL_MS,
    } = options;

    for (let attempt = 0; attempt <= retryTimes; attempt++) {
      const result = await redis.set(
        this.lockKey,
        this.lockValue,
        'PX',
        timeoutMs,
        'NX'
      );

      if (result === 'OK') {
        this.locked = true;
        logger.debug(`Lock acquired: ${this.lockKey}, attempt ${attempt}`);
        return true;
      }

      if (attempt < retryTimes) {
        await sleep(retryIntervalMs * (attempt + 1));
      }
    }

    logger.warn(`Failed to acquire lock after ${retryTimes} retries: ${this.lockKey}`);
    return false;
  }

  async release(): Promise<boolean> {
    if (!this.locked) return true;

    const unlockScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;

    try {
      const result = await redis.eval(unlockScript, 1, this.lockKey, this.lockValue);
      this.locked = false;
      logger.debug(`Lock released: ${this.lockKey}, result: ${result}`);
      return result === 1;
    } catch (err) {
      logger.error(`Error releasing lock ${this.lockKey}:`, err);
      return false;
    }
  }

  isLocked(): boolean {
    return this.locked;
  }
}

export async function withLock<T>(
  lockKey: string,
  fn: () => Promise<T>,
  options: LockOptions = {}
): Promise<T> {
  const lock = new DistributedLock(lockKey);
  const acquired = await lock.acquire(options);

  if (!acquired) {
    throwAppError(ErrorCodes.LOCK_ACQUIRE_FAILED);
  }

  try {
    return await fn();
  } finally {
    await lock.release();
  }
}
