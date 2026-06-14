import { ActivityConfig, UserContext, GrayRule, QualificationRule } from '../../types';
import { GrayReleaseMode, QualificationMatchMode } from '../../types/enums';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, isInTimeRange, now, hashCode } from '../../common/utils';
import { ErrorCodes, throwAppError } from '../../types/errors';
import { logger } from '../../config/logger';

export class ActivityService {
  async createActivity(config: Omit<ActivityConfig, 'createdAt' | 'updatedAt'>): Promise<ActivityConfig> {
    const timestamp = now();
    const activity: ActivityConfig = {
      ...config,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const key = RedisKey.activity(config.activityId);
    await redis.set(key, JSON.stringify(activity));
    await redis.sadd(RedisKey.activityList(), config.activityId);

    logger.info(`Activity created: ${config.activityId} - ${config.activityName}`);
    return activity;
  }

  async updateActivity(activityId: string, updates: Partial<ActivityConfig>): Promise<ActivityConfig> {
    const existing = await this.getActivity(activityId);
    if (!existing) {
      throwAppError(ErrorCodes.ACTIVITY_NOT_FOUND);
    }

    const updated: ActivityConfig = {
      ...existing,
      ...updates,
      activityId,
      updatedAt: now(),
    };

    await redis.set(RedisKey.activity(activityId), JSON.stringify(updated));
    logger.info(`Activity updated: ${activityId}`);
    return updated;
  }

  async getActivity(activityId: string): Promise<ActivityConfig | null> {
    const data = await redis.get(RedisKey.activity(activityId));
    return safeJsonParse<ActivityConfig | null>(data, null);
  }

  async getActivityOrThrow(activityId: string): Promise<ActivityConfig> {
    const activity = await this.getActivity(activityId);
    if (!activity) {
      throwAppError(ErrorCodes.ACTIVITY_NOT_FOUND, { activityId });
    }
    return activity;
  }

  async listActivities(status?: string): Promise<ActivityConfig[]> {
    const ids = await redis.smembers(RedisKey.activityList());
    const activities: ActivityConfig[] = [];

    for (const id of ids) {
      const activity = await this.getActivity(id);
      if (activity) {
        if (!status || activity.status === status) {
          activities.push(activity);
        }
      }
    }

    return activities.sort((a, b) => b.createdAt - a.createdAt);
  }

  async validateActivityBasic(activity: ActivityConfig, userCtx: UserContext): Promise<void> {
    if (activity.status !== 'online') {
      throwAppError(ErrorCodes.ACTIVITY_NOT_ONLINE, { status: activity.status });
    }

    const ts = now();
    if (ts < activity.timeRange.startTime) {
      throwAppError(ErrorCodes.ACTIVITY_NOT_STARTED, {
        startTime: activity.timeRange.startTime,
      });
    }
    if (ts > activity.timeRange.endTime) {
      throwAppError(ErrorCodes.ACTIVITY_ENDED, {
        endTime: activity.timeRange.endTime,
      });
    }

    if (activity.channels && activity.channels.length > 0 && userCtx.channel) {
      if (!activity.channels.includes(userCtx.channel)) {
        throwAppError(ErrorCodes.CHANNEL_NOT_ALLOWED, {
          channel: userCtx.channel,
          allowedChannels: activity.channels,
        });
      }
    }
  }

  checkGrayRelease(activity: ActivityConfig, userCtx: UserContext): boolean {
    if (!activity.grayRules || activity.grayRules.length === 0) {
      return true;
    }

    for (const rule of activity.grayRules) {
      if (this.matchGrayRule(rule, userCtx)) {
        return true;
      }
    }

    return false;
  }

  private matchGrayRule(rule: GrayRule, userCtx: UserContext): boolean {
    switch (rule.mode) {
      case GrayReleaseMode.USER_ID:
        return !!rule.userIds?.includes(userCtx.userId);

      case GrayReleaseMode.USER_TAG:
        if (!userCtx.userTags || !rule.userTags) return false;
        return rule.userTags.some((tag: string) => userCtx.userTags!.includes(tag));

      case GrayReleaseMode.USER_LEVEL:
        if (userCtx.userLevel === undefined || !rule.userLevels) return false;
        return rule.userLevels.includes(userCtx.userLevel);

      case GrayReleaseMode.REGION:
        if (!userCtx.region?.province || !rule.regions) return false;
        return rule.regions.includes(userCtx.region.province);

      case GrayReleaseMode.CHANNEL:
        if (!userCtx.channel || !rule.channels) return false;
        return rule.channels.includes(userCtx.channel);

      case GrayReleaseMode.RATIO: {
        const ratio = rule.ratio ?? 0;
        const hash = hashCode(userCtx.userId);
        return (hash % 100) / 100 < ratio;
      }

      default:
        return false;
    }
  }

  validateGrayRelease(activity: ActivityConfig, userCtx: UserContext): void {
    const allowed = this.checkGrayRelease(activity, userCtx);
    if (!allowed) {
      throwAppError(ErrorCodes.GRAY_NOT_ALLOWED, { userId: userCtx.userId });
    }
  }

  checkQualification(activity: ActivityConfig, userCtx: UserContext): { passed: boolean; reasons: string[] } {
    const reasons: string[] = [];
    if (!activity.qualificationRule) {
      return { passed: true, reasons };
    }

    const rule = activity.qualificationRule;
    const checks: { passed: boolean; reason?: string }[] = [];

    if (rule.requiredTags && rule.requiredTags.length > 0) {
      const userTags = userCtx.userTags || [];
      const hasAllTags = rule.requiredTags.every((t: string) => userTags.includes(t));
      checks.push({
        passed: hasAllTags,
        reason: hasAllTags ? undefined : `缺少必要标签: ${rule.requiredTags!.filter((t: string) => !userTags.includes(t)).join(',')}`,
      });
    }

    if (rule.minLevel !== undefined) {
      const level = userCtx.userLevel ?? 0;
      const passed = level >= rule.minLevel;
      checks.push({
        passed,
        reason: passed ? undefined : `用户等级 ${level} 低于要求 ${rule.minLevel}`,
      });
    }

    if (rule.maxLevel !== undefined) {
      const level = userCtx.userLevel ?? 0;
      const passed = level <= rule.maxLevel;
      checks.push({
        passed,
        reason: passed ? undefined : `用户等级 ${level} 高于限制 ${rule.maxLevel}`,
      });
    }

    if (rule.allowedRegions && rule.allowedRegions.length > 0) {
      const province = userCtx.region?.province;
      const passed = !!province && rule.allowedRegions.includes(province);
      checks.push({
        passed,
        reason: passed ? undefined : `所在地区 ${province || '未知'} 不在允许范围内`,
      });
    }

    if (rule.blockedRegions && rule.blockedRegions.length > 0) {
      const province = userCtx.region?.province;
      const passed = !province || !rule.blockedRegions.includes(province);
      checks.push({
        passed,
        reason: passed ? undefined : `所在地区 ${province} 被限制参与`,
      });
    }

    if (rule.matchMode === QualificationMatchMode.AND) {
      const allPassed = checks.every((c) => c.passed);
      return {
        passed: allPassed,
        reasons: allPassed ? [] : checks.filter((c) => !c.passed).map((c) => c.reason!),
      };
    } else {
      const anyPassed = checks.length === 0 || checks.some((c) => c.passed);
      return {
        passed: anyPassed,
        reasons: anyPassed ? [] : ['不满足任一参与条件'],
      };
    }
  }

  validateQualification(activity: ActivityConfig, userCtx: UserContext): void {
    const result = this.checkQualification(activity, userCtx);
    if (!result.passed) {
      throwAppError(ErrorCodes.QUALIFICATION_NOT_MET, { reasons: result.reasons });
    }
  }

  isActivityActive(activity: ActivityConfig): boolean {
    return (
      activity.status === 'online' &&
      isInTimeRange(activity.timeRange.startTime, activity.timeRange.endTime)
    );
  }
}

export const activityService = new ActivityService();
