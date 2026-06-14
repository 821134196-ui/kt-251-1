import { ActivityConfig, PrizePoolConfig, RiskControlRule } from '../types';
import { PlayType, PrizeType, StockDeductMode, DrawSource, GrayReleaseMode, QualificationMatchMode } from '../types/enums';
import { activityService } from '../modules/activity/activityService';
import { prizePoolService } from '../modules/prizePool/PrizePoolService';
import { riskControlService } from '../modules/risk/RiskControlService';
import { now, todayStr } from '../common/utils';
import { logger } from '../config/logger';

export class SampleDataInitializer {
  static getSampleRiskRule(): RiskControlRule {
    return {
      ruleId: 'risk_rule_default',
      frequencyControl: {
        maxDrawsPerMinute: 30,
        maxDrawsPerHour: 300,
        maxDrawsPerDay: 1000,
        maxWinsPerDay: 50,
        maxPrizeLevelPerDay: 3,
      },
      deviceFingerprintCheck: true,
      ipCheck: true,
      maxDevicesPerUser: 5,
      maxAccountsPerIp: 10,
      enableBlacklist: true,
      anomalyDetection: {
        enabled: true,
        winRateThreshold: 0.4,
        consecutiveWinsThreshold: 3,
        highValuePrizeReview: true,
        minPrizeLevelForReview: 2,
      },
      manualReviewHook: {
        webhookUrl: 'https://example.com/webhook/review',
        notifyEmails: ['admin@example.com'],
      },
    };
  }

  static getSampleWheelPrizePool(): PrizePoolConfig {
    return {
      poolId: 'pool_wheel_demo',
      poolName: '大转盘演示奖池',
      stockDeductMode: StockDeductMode.TOTAL,
      notWonProbability: 30,
      guaranteeCount: 10,
      guaranteePrizeIds: ['prize_points_100', 'prize_coupon_50'],
      dynamicProbabilityRules: [
        {
          ruleId: 'dyn_1',
          triggerCondition: { type: 'consecutive_not_won', threshold: 5 },
          adjustments: [
            { prizeId: 'prize_points_100', multiplier: 2 },
            { prizeId: 'prize_coupon_50', multiplier: 1.5 },
          ],
        },
      ],
      prizes: [
        {
          prizeId: 'prize_iphone',
          prizeName: 'iPhone 15 Pro Max',
          prizeType: PrizeType.PHYSICAL,
          prizeLevel: 1,
          probability: 0.1,
          totalStock: 10,
          remainingStock: 10,
          imageUrl: 'https://example.com/iphone.png',
          description: '旗舰手机',
          requiresReview: true,
          consolationIfFailed: true,
        },
        {
          prizeId: 'prize_airpods',
          prizeName: 'AirPods Pro',
          prizeType: PrizeType.PHYSICAL,
          prizeLevel: 2,
          probability: 2,
          totalStock: 50,
          remainingStock: 50,
          imageUrl: 'https://example.com/airpods.png',
          description: '无线耳机',
          requiresReview: true,
          consolationIfFailed: true,
        },
        {
          prizeId: 'prize_coupon_200',
          prizeName: '200元优惠券',
          prizeType: PrizeType.COUPON,
          prizeLevel: 3,
          probability: 5,
          totalStock: 200,
          remainingStock: 200,
          couponTemplateId: 'CPN_200_OFF',
          requiresReview: false,
        },
        {
          prizeId: 'prize_coupon_50',
          prizeName: '50元优惠券',
          prizeType: PrizeType.COUPON,
          prizeLevel: 4,
          probability: 15,
          totalStock: 1000,
          remainingStock: 1000,
          couponTemplateId: 'CPN_50_OFF',
          requiresReview: false,
        },
        {
          prizeId: 'prize_points_500',
          prizeName: '500积分',
          prizeType: PrizeType.POINTS,
          prizeLevel: 4,
          probability: 10,
          totalStock: 5000,
          remainingStock: 5000,
          pointsAmount: 500,
          requiresReview: false,
        },
        {
          prizeId: 'prize_points_100',
          prizeName: '100积分',
          prizeType: PrizeType.POINTS,
          prizeLevel: 5,
          probability: 30,
          totalStock: 50000,
          remainingStock: 50000,
          pointsAmount: 100,
          requiresReview: false,
        },
      ],
    };
  }

  static getSampleGrid9PrizePool(): PrizePoolConfig {
    const basePool = this.getSampleWheelPrizePool();
    return {
      ...basePool,
      poolId: 'pool_grid9_demo',
      poolName: '九宫格演示奖池',
      guaranteeCount: 8,
    };
  }

  static getSampleGoldenEggPrizePool(): PrizePoolConfig {
    const basePool = this.getSampleWheelPrizePool();
    return {
      ...basePool,
      poolId: 'pool_egg_demo',
      poolName: '砸金蛋演示奖池',
      notWonProbability: 20,
      guaranteeCount: 5,
    };
  }

  static getSampleScratchPrizePool(): PrizePoolConfig {
    const basePool = this.getSampleWheelPrizePool();
    return {
      ...basePool,
      poolId: 'pool_scratch_demo',
      poolName: '刮刮卡演示奖池',
      notWonProbability: 10,
      guaranteeCount: 3,
    };
  }

  static getSampleActivity(
    playType: PlayType,
    poolId: string,
    riskRuleId: string
  ): Omit<ActivityConfig, 'createdAt' | 'updatedAt'> {
    const names: Record<PlayType, string> = {
      [PlayType.WHEEL]: '新春幸运大转盘',
      [PlayType.GRID_9]: '新春欢乐九宫格',
      [PlayType.GOLDEN_EGG]: '新春福运砸金蛋',
      [PlayType.SCRATCH_CARD]: '新春好运刮刮卡',
    };

    const oneDay = 24 * 60 * 60 * 1000;
    const startTime = now() - oneDay;
    const endTime = now() + 30 * oneDay;

    return {
      activityId: `act_${playType}_demo`,
      activityName: names[playType],
      playType,
      status: 'online',
      timeRange: { startTime, endTime },
      channels: ['app', 'h5', 'mini_program', 'default'],
      grayRules: [
        {
          mode: GrayReleaseMode.RATIO,
          ratio: 1.0,
        },
      ],
      qualificationRule: {
        matchMode: QualificationMatchMode.AND,
        minLevel: 1,
        requiredTags: [],
      },
      prizePoolId: poolId,
      accountRule: {
        activityId: `act_${playType}_demo`,
        sourceRules: [
          {
            source: DrawSource.DAILY_FREE,
            enabled: true,
            dailyFree: { count: 3, resetHour: 0 },
          },
          {
            source: DrawSource.TASK,
            enabled: true,
          },
          {
            source: DrawSource.CONSUME,
            enabled: true,
            consumeAmount: 100,
          },
          {
            source: DrawSource.POINTS_EXCHANGE,
            enabled: true,
            exchangePoints: 100,
          },
        ],
        maxDailyDraws: 50,
        maxTotalDraws: 1000,
      },
      riskRuleId,
      consolationPrize: {
        enabled: true,
        fallbackType: PrizeType.POINTS,
        fallbackValue: 50,
      },
      deliveryRuleId: 'delivery_default',
      templateConfig: {
        theme: 'spring_festival',
        background: 'red',
        showConfetti: true,
      },
    };
  }

  static async initAll(): Promise<void> {
    logger.info('Initializing sample data...');

    try {
      const riskRule = this.getSampleRiskRule();
      await riskControlService.createRule(riskRule);
      logger.info(`Risk rule created: ${riskRule.ruleId}`);

      const pools = [
        this.getSampleWheelPrizePool(),
        this.getSampleGrid9PrizePool(),
        this.getSampleGoldenEggPrizePool(),
        this.getSampleScratchPrizePool(),
      ];

      for (const pool of pools) {
        await prizePoolService.createPrizePool(pool);
        logger.info(`Prize pool created: ${pool.poolId}`);
      }

      const poolMap: Record<PlayType, string> = {
        [PlayType.WHEEL]: 'pool_wheel_demo',
        [PlayType.GRID_9]: 'pool_grid9_demo',
        [PlayType.GOLDEN_EGG]: 'pool_egg_demo',
        [PlayType.SCRATCH_CARD]: 'pool_scratch_demo',
      };

      for (const playType of Object.values(PlayType)) {
        const activity = this.getSampleActivity(playType, poolMap[playType], riskRule.ruleId);
        await activityService.createActivity(activity);
        logger.info(`Activity created: ${activity.activityId} (${activity.activityName})`);
      }

      logger.info(`Sample data initialization completed on ${todayStr()}`);
    } catch (err) {
      logger.error('Sample data init failed:', err);
      throw err;
    }
  }
}
