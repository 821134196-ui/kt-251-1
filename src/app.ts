import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { config } from './config';
import { logger } from './config/logger';
import { apiRouter } from './api/routes';
import {
  traceIdMiddleware,
  authMockMiddleware,
  requestLoggerMiddleware,
  errorHandlerMiddleware,
} from './api/middleware';
import { SampleDataInitializer } from './bootstrap/SampleDataInitializer';

async function createApp(): Promise<express.Express> {
  const app = express();

  app.set('trust proxy', true);
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use(traceIdMiddleware);
  app.use(authMockMiddleware);
  app.use(requestLoggerMiddleware);

  app.get('/', (_req, res) => {
    res.json({
      name: 'Lottery Engine - 营销抽奖活动引擎',
      version: '1.0.0',
      features: [
        '多玩法支持：大转盘 / 九宫格 / 砸金蛋 / 刮刮卡',
        '活动周期 / 玩法 / 渠道 / 灰度开关',
        '奖池库存：按奖项 / 时段 / 总量 配置',
        '多奖项概率 / N次保底 / 动态概率',
        '抽奖次数：每日免费 / 任务 / 消费 / 积分兑换',
        '参与资格：标签 / 等级 / 地域',
        '原子化抽奖事务 & 幂等 & 库存不超发',
        '发放器可插拔：优惠券 / 积分 / 实物',
        '失败补偿 & 安慰奖',
        '风控：设备指纹 / IP / 频控 / 黑名单 / 人工审核',
        '中奖记录 / 实时滚动播报 / 数据看板',
      ],
      endpoints: {
        health: '/api/health',
        activities: '/api/activities',
        draw: '/api/draw',
        dashboard: '/api/admin/activities/:activityId/dashboard',
      },
      docs: 'See README.md for architecture & design decisions',
    });
  });

  app.use('/api', apiRouter);

  app.use((req, res, _next) => {
    res.status(404).json({
      code: 40400,
      message: `Route not found: ${req.method} ${req.path}`,
    });
  });

  app.use(errorHandlerMiddleware as express.ErrorRequestHandler);

  return app;
}

async function bootstrap(): Promise<void> {
  const app = await createApp();

  try {
    await SampleDataInitializer.initAll();
  } catch (err) {
    logger.warn('Sample data init skipped (Redis not available?):', err instanceof Error ? err.message : err);
  }

  const server = app.listen(config.port, () => {
    logger.info(`
╔══════════════════════════════════════════════════════════════╗
║        🎰 Lottery Engine - 营销抽奖活动引擎 v1.0.0          ║
╠══════════════════════════════════════════════════════════════╣
║  HTTP Server: http://localhost:${config.port}                        ║
║  API Prefix:  /api/*                                         ║
║  Health:      http://localhost:${config.port}/api/health                ║
║  Homepage:    http://localhost:${config.port}/                           ║
╠══════════════════════════════════════════════════════════════╣
║  演示活动 (4种玩法) 已自动初始化:                             ║
║    • act_wheel_demo       - 大转盘                           ║
║    • act_grid9_demo       - 九宫格                           ║
║    • act_egg_demo         - 砸金蛋                           ║
║    • act_scratch_demo     - 刮刮卡                           ║
╠══════════════════════════════════════════════════════════════╣
║  快速测试:                                                    ║
║    curl -X POST http://localhost:${config.port}/api/draw \\             ║
║      -H "x-user-id: test_user_001" \\                         ║
║      -H "Content-Type: application/json" \\                   ║
║      -d '{"activityId":"act_wheel_demo","drawSource":"daily_free", "idempotentKey":"test001"}'
╚══════════════════════════════════════════════════════════════╝
    `);
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        const { RedisManager } = await import('./config/redis');
        await RedisManager.close();
      } catch (err) {
        logger.error('Error during shutdown:', err);
      }
      logger.info('Shutdown complete.');
      process.exit(0);
    });

    setTimeout(() => {
      logger.error('Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception:', err);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection:', reason);
  });
}

if (require.main === module) {
  bootstrap().catch((err) => {
    logger.error('Bootstrap failed:', err);
    process.exit(1);
  });
}

export { createApp, bootstrap };
