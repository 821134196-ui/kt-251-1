import dotenv from 'dotenv';
dotenv.config();

export interface AppConfig {
  port: number;
  redis: {
    host: string;
    port: number;
    password?: string;
    db: number;
  };
  nodeEnv: string;
  lottery: {
    lockTimeoutMs: number;
    maxRetryTimes: number;
    defaultExpireSeconds: number;
    broadcastLimit: number;
  };
}

export const config: AppConfig = {
  port: parseInt(process.env.PORT || '3000', 10),
  redis: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB || '0', 10),
  },
  nodeEnv: process.env.NODE_ENV || 'development',
  lottery: {
    lockTimeoutMs: 5000,
    maxRetryTimes: 3,
    defaultExpireSeconds: 86400 * 30,
    broadcastLimit: 50,
  },
};
