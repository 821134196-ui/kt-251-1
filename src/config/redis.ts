import Redis from 'ioredis';
import { config } from './index';
import { logger } from './logger';

class RedisManager {
  private static instance: Redis | null = null;

  static getClient(): Redis {
    if (!RedisManager.instance) {
      RedisManager.instance = new Redis({
        host: config.redis.host,
        port: config.redis.port,
        password: config.redis.password,
        db: config.redis.db,
        retryStrategy(times) {
          const delay = Math.min(times * 200, 2000);
          logger.warn(`Redis reconnecting attempt ${times}, next delay: ${delay}ms`);
          return delay;
        },
      });

      RedisManager.instance.on('connect', () => {
        logger.info('Redis connected successfully');
      });

      RedisManager.instance.on('error', (err) => {
        logger.error('Redis connection error:', err);
      });
    }
    return RedisManager.instance;
  }

  static async close(): Promise<void> {
    if (RedisManager.instance) {
      await RedisManager.instance.quit();
      RedisManager.instance = null;
    }
  }
}

export const redis = RedisManager.getClient();
export { RedisManager };
