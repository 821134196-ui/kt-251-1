import { RiskControlRule, UserContext, DrawRecord, PrizeConfig } from '../../types';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, now, todayStr } from '../../common/utils';
import { ErrorCodes, throwAppError } from '../../types/errors';
import { logger } from '../../config/logger';

export interface RiskCheckResult {
  passed: boolean;
  flags: string[];
  requiresReview: boolean;
  rejectReasons: string[];
}

export class RiskControlService {
  async createRule(rule: RiskControlRule): Promise<RiskControlRule> {
    await redis.set(RedisKey.riskRule(rule.ruleId), JSON.stringify(rule));
    logger.info(`Risk rule created: ${rule.ruleId}`);
    return rule;
  }

  async getRule(ruleId: string): Promise<RiskControlRule | null> {
    const data = await redis.get(RedisKey.riskRule(ruleId));
    return safeJsonParse<RiskControlRule | null>(data, null);
  }

  async getRuleOrDefault(ruleId?: string): Promise<RiskControlRule> {
    if (ruleId) {
      const rule = await this.getRule(ruleId);
      if (rule) return rule;
    }
    return this.getDefaultRule();
  }

  private getDefaultRule(): RiskControlRule {
    return {
      ruleId: 'default',
      frequencyControl: {
        maxDrawsPerMinute: 60,
        maxDrawsPerHour: 600,
        maxDrawsPerDay: 10000,
      },
      deviceFingerprintCheck: true,
      ipCheck: true,
      enableBlacklist: true,
      anomalyDetection: {
        enabled: true,
        winRateThreshold: 0.5,
        consecutiveWinsThreshold: 5,
        highValuePrizeReview: true,
        minPrizeLevelForReview: 1,
      },
    };
  }

  async addToBlacklist(
    entityType: 'user_id' | 'device_id' | 'ip',
    entityValue: string,
    reason: string,
    operator: string,
    expireSeconds?: number
  ): Promise<void> {
    const entry = {
      entityType,
      entityValue,
      reason,
      operator,
      expireTime: expireSeconds ? now() + expireSeconds * 1000 : undefined,
      createdAt: now(),
    };

    const key = RedisKey.blacklist(entityType, entityValue);
    if (expireSeconds) {
      await redis.setex(key, expireSeconds, JSON.stringify(entry));
    } else {
      await redis.set(key, JSON.stringify(entry));
    }

    logger.warn(`Added to blacklist: ${entityType}=${entityValue}, reason=${reason}`);
  }

  async removeFromBlacklist(
    entityType: 'user_id' | 'device_id' | 'ip',
    entityValue: string
  ): Promise<void> {
    await redis.del(RedisKey.blacklist(entityType, entityValue));
    logger.info(`Removed from blacklist: ${entityType}=${entityValue}`);
  }

  async isBlacklisted(userCtx: UserContext): Promise<{ blacklisted: boolean; reason?: string }> {
    const checks: Array<{ type: string; value: string | undefined }> = [
      { type: 'user_id', value: userCtx.userId },
    ];

    if (userCtx.deviceId) {
      checks.push({ type: 'device_id', value: userCtx.deviceId });
    }
    if (userCtx.ip) {
      checks.push({ type: 'ip', value: userCtx.ip });
    }

    for (const check of checks) {
      if (!check.value) continue;
      const data = await redis.get(RedisKey.blacklist(check.type, check.value));
      if (data) {
        const entry = safeJsonParse(data, null as any);
        if (entry) {
          return { blacklisted: true, reason: entry.reason };
        }
      }
    }

    return { blacklisted: false };
  }

  private async incrAndGet(key: string, windowSeconds: number): Promise<number> {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
    return count;
  }

  async checkFrequency(
    rule: RiskControlRule,
    userCtx: UserContext,
    activityId: string
  ): Promise<{ passed: boolean; flags: string[] }> {
    const flags: string[] = [];
    const fc = rule.frequencyControl;
    const today = todayStr();

    if (fc.maxDrawsPerMinute) {
      const userKey = RedisKey.freqUser(userCtx.userId, activityId, `min:${Math.floor(now() / 60000)}`);
      const count = await this.incrAndGet(userKey, 120);
      if (count > fc.maxDrawsPerMinute) {
        flags.push('USER_MINUTE_FREQ_EXCEED');
      }
    }

    if (fc.maxDrawsPerHour) {
      const userKey = RedisKey.freqUser(userCtx.userId, activityId, `hour:${Math.floor(now() / 3600000)}`);
      const count = await this.incrAndGet(userKey, 7200);
      if (count > fc.maxDrawsPerHour) {
        flags.push('USER_HOUR_FREQ_EXCEED');
      }
    }

    if (userCtx.deviceId && rule.deviceFingerprintCheck) {
      if (fc.maxDrawsPerMinute) {
        const deviceKey = RedisKey.freqDevice(userCtx.deviceId, activityId, `min:${Math.floor(now() / 60000)}`);
        const count = await this.incrAndGet(deviceKey, 120);
        if (count > fc.maxDrawsPerMinute * 2) {
          flags.push('DEVICE_MINUTE_FREQ_EXCEED');
        }
      }
    }

    if (userCtx.ip && rule.ipCheck) {
      if (fc.maxDrawsPerMinute) {
        const ipKey = RedisKey.freqIp(userCtx.ip, activityId, `min:${Math.floor(now() / 60000)}`);
        const count = await this.incrAndGet(ipKey, 120);
        if (count > fc.maxDrawsPerMinute * 10) {
          flags.push('IP_MINUTE_FREQ_EXCEED');
        }
      }
    }

    const passed = flags.length === 0;
    return { passed, flags };
  }

  checkAnomaly(
    rule: RiskControlRule,
    prize: PrizeConfig | null,
    userHistory: {
      totalDraws: number;
      totalWins: number;
      consecutiveWins: number;
    }
  ): { requiresReview: boolean; flags: string[] } {
    const flags: string[] = [];
    const ad = rule.anomalyDetection;

    if (!ad.enabled) {
      return { requiresReview: false, flags };
    }

    if (ad.consecutiveWinsThreshold !== undefined) {
      if (prize && userHistory.consecutiveWins + 1 > ad.consecutiveWinsThreshold) {
        flags.push('CONSECUTIVE_WINS_EXCEED');
      }
    }

    if (ad.winRateThreshold !== undefined && userHistory.totalDraws >= 20) {
      const winRate = (userHistory.totalWins + (prize ? 1 : 0)) / (userHistory.totalDraws + 1);
      if (winRate > ad.winRateThreshold) {
        flags.push('WIN_RATE_ABNORMAL');
      }
    }

    if (prize && ad.highValuePrizeReview && ad.minPrizeLevelForReview !== undefined) {
      if (prize.prizeLevel <= ad.minPrizeLevelForReview) {
        flags.push('HIGH_VALUE_PRIZE');
      }
    }

    const requiresReview = flags.length > 0;
    return { requiresReview, flags };
  }

  async performPreDrawCheck(
    ruleId: string | undefined,
    userCtx: UserContext,
    activityId: string
  ): Promise<RiskCheckResult> {
    const rule = await this.getRuleOrDefault(ruleId);
    const result: RiskCheckResult = {
      passed: true,
      flags: [],
      requiresReview: false,
      rejectReasons: [],
    };

    if (rule.enableBlacklist) {
      const bl = await this.isBlacklisted(userCtx);
      if (bl.blacklisted) {
        result.passed = false;
        result.flags.push('BLACKLISTED');
        result.rejectReasons.push(bl.reason || '已被黑名单拦截');
        return result;
      }
    }

    const freqResult = await this.checkFrequency(rule, userCtx, activityId);
    if (!freqResult.passed) {
      result.flags.push(...freqResult.flags);
      const hardBlocks = freqResult.flags.filter(
        (f) => f.includes('USER_MINUTE') || f.includes('USER_HOUR')
      );
      if (hardBlocks.length > 0) {
        result.passed = false;
        result.rejectReasons.push('抽奖频率过高，请稍后再试');
      }
    }

    return result;
  }

  performPostDrawCheck(
    ruleId: string | undefined,
    prize: PrizeConfig | null,
    userHistory: { totalDraws: number; totalWins: number; consecutiveWins: number }
  ): RiskCheckResult {
    const rule = this.getRuleInternal(ruleId);
    const result: RiskCheckResult = {
      passed: true,
      flags: [],
      requiresReview: false,
      rejectReasons: [],
    };

    const anomalyResult = this.checkAnomaly(rule, prize, userHistory);
    result.flags.push(...anomalyResult.flags);
    result.requiresReview = anomalyResult.requiresReview;

    return result;
  }

  private getRuleInternal(ruleId?: string): RiskControlRule {
    const defaultRule = this.getDefaultRule();
    if (!ruleId) return defaultRule;
    return defaultRule;
  }

  triggerManualReviewHook(
    rule: RiskControlRule,
    record: DrawRecord
  ): void {
    if (!rule.manualReviewHook) return;

    if (rule.manualReviewHook.webhookUrl) {
      logger.info(
        `Manual review webhook triggered for draw ${record.drawId}: ${rule.manualReviewHook.webhookUrl}`
      );
    }

    if (rule.manualReviewHook.notifyEmails) {
      logger.info(
        `Manual review email notification for draw ${record.drawId}: ${rule.manualReviewHook.notifyEmails.join(',')}`
      );
    }
  }
}

export const riskControlService = new RiskControlService();
