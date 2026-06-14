import { DrawRecord, BroadcastItem, DashboardStats, UserContext, PrizeConfig } from '../../types';
import { DrawStatus, PlayType, PrizeType, DrawSource, DeliveryStatus } from '../../types/enums';
import { redis } from '../../config/redis';
import { RedisKey } from '../../common/RedisKey';
import { safeJsonParse, now, todayStr, getDisplayName, generateId } from '../../common/utils';
import { config } from '../../config';
import { logger } from '../../config/logger';

export class DataBroadcastService {
  async saveDrawRecord(record: DrawRecord): Promise<void> {
    const key = RedisKey.drawRecord(record.drawId);
    await redis.set(key, JSON.stringify(record));
    await redis.sadd(RedisKey.drawRecordByActivity(record.activityId), record.drawId);
    await redis.sadd(RedisKey.drawRecordByUser(record.userId, record.activityId), record.drawId);
  }

  async getDrawRecord(drawId: string): Promise<DrawRecord | null> {
    const data = await redis.get(RedisKey.drawRecord(drawId));
    return safeJsonParse<DrawRecord | null>(data, null);
  }

  async updateDrawRecord(drawId: string, updates: Partial<DrawRecord>): Promise<DrawRecord | null> {
    const record = await this.getDrawRecord(drawId);
    if (!record) return null;

    const updated: DrawRecord = {
      ...record,
      ...updates,
      updatedAt: now(),
    };

    await this.saveDrawRecord(updated);
    return updated;
  }

  async getUserDrawRecords(
    userId: string,
    activityId: string,
    offset = 0,
    limit = 20
  ): Promise<{ records: DrawRecord[]; total: number }> {
    const setKey = RedisKey.drawRecordByUser(userId, activityId);
    const ids = (await redis.sort(setKey, 'BY', 'nosort', 'DESC', 'LIMIT', offset.toString(), limit.toString())) as string[];
    const total = await redis.scard(setKey);

    const records: DrawRecord[] = [];
    for (const id of ids) {
      const record = await this.getDrawRecord(id);
      if (record) records.push(record);
    }

    return { records, total };
  }

  async getActivityDrawRecords(
    activityId: string,
    offset = 0,
    limit = 50
  ): Promise<{ records: DrawRecord[]; total: number }> {
    const setKey = RedisKey.drawRecordByActivity(activityId);
    const count = await redis.scard(setKey);
    const ids = (await redis.sort(setKey, 'BY', 'nosort', 'DESC', 'LIMIT', offset.toString(), limit.toString())) as string[];

    const records: DrawRecord[] = [];
    for (const id of ids) {
      const record = await this.getDrawRecord(id);
      if (record) records.push(record);
    }

    return { records, total: count };
  }

  async addBroadcast(
    activityId: string,
    userId: string,
    prizeName: string,
    prizeLevel: number,
    playType: PlayType
  ): Promise<BroadcastItem> {
    const item: BroadcastItem = {
      id: generateId('B'),
      activityId,
      userId,
      userDisplayName: getDisplayName(userId),
      prizeName,
      prizeLevel,
      playType,
      timestamp: now(),
    };

    const key = RedisKey.broadcast(activityId);
    await redis.lpush(key, JSON.stringify(item));
    await redis.ltrim(key, 0, config.lottery.broadcastLimit - 1);

    logger.debug(`Broadcast added: activity=${activityId}, prize=${prizeName}`);
    return item;
  }

  async getBroadcasts(activityId: string, limit = 20): Promise<BroadcastItem[]> {
    const key = RedisKey.broadcast(activityId);
    const data = await redis.lrange(key, 0, limit - 1);
    return data.map((str) => safeJsonParse<BroadcastItem>(str, {} as BroadcastItem));
  }

  async updateDashboard(
    activityId: string,
    params: {
      drawSource: DrawSource;
      isWon: boolean;
      prize?: PrizeConfig;
      isAnomaly?: boolean;
      deliveryStatus?: DeliveryStatus;
    }
  ): Promise<void> {
    const date = todayStr();
    const key = RedisKey.dashboard(activityId, date);

    const emptyStats: DashboardStats = {
      activityId,
      date,
      totalDraws: 0,
      totalUsers: 0,
      totalWins: 0,
      winRate: 0,
      prizeBreakdown: {},
      sourceBreakdown: {
        [DrawSource.DAILY_FREE]: 0,
        [DrawSource.TASK]: 0,
        [DrawSource.CONSUME]: 0,
        [DrawSource.POINTS_EXCHANGE]: 0,
      },
      deliveryStats: {
        pending: 0,
        success: 0,
        failed: 0,
      },
      anomalyCount: 0,
    };

    const statsScript = `
      local key = KEYS[1]
      local is_new_user = ARGV[1]
      local is_won = ARGV[2]
      local draw_source = ARGV[3]
      local prize_id = ARGV[4]
      local prize_name = ARGV[5]
      local is_anomaly = ARGV[6]
      local delivery_status = ARGV[7]
      
      local data = redis.call("get", key)
      local stats
      if data then
        stats = cjson.decode(data)
      else
        stats = {
          activityId = ARGV[8],
          date = ARGV[9],
          totalDraws = 0,
          totalUsers = 0,
          totalWins = 0,
          winRate = 0,
          prizeBreakdown = {},
          sourceBreakdown = {},
          deliveryStats = { pending = 0, success = 0, failed = 0 },
          anomalyCount = 0
        }
      end
      
      stats.totalDraws = stats.totalDraws + 1
      
      if is_new_user == "1" then
        stats.totalUsers = stats.totalUsers + 1
      end
      
      if is_won == "1" then
        stats.totalWins = stats.totalWins + 1
      end
      
      if stats.totalDraws > 0 then
        stats.winRate = stats.totalWins / stats.totalDraws
      end
      
      if stats.sourceBreakdown[draw_source] then
        stats.sourceBreakdown[draw_source] = stats.sourceBreakdown[draw_source] + 1
      else
        stats.sourceBreakdown[draw_source] = 1
      end
      
      if prize_id ~= "" and prize_id ~= nil then
        if not stats.prizeBreakdown[prize_id] then
          stats.prizeBreakdown[prize_id] = { name = prize_name, count = 0, stockUsed = 0 }
        end
        stats.prizeBreakdown[prize_id].count = stats.prizeBreakdown[prize_id].count + 1
        stats.prizeBreakdown[prize_id].stockUsed = stats.prizeBreakdown[prize_id].stockUsed + 1
      end
      
      if is_anomaly == "1" then
        stats.anomalyCount = stats.anomalyCount + 1
      end
      
      if delivery_status ~= "" and delivery_status ~= nil then
        if stats.deliveryStats[delivery_status] ~= nil then
          stats.deliveryStats[delivery_status] = stats.deliveryStats[delivery_status] + 1
        end
      end
      
      redis.call("set", key, cjson.encode(stats))
      return "OK"
    `;

    const isNewUserKey = `dashboard:user:${activityId}:${date}`;
    const _ = await redis.set(`${isNewUserKey}:${params.drawSource}`, '1', 'EX', 86400 * 2, 'NX');

    let existing = await redis.get(key);
    let stats: DashboardStats = existing ? safeJsonParse(existing, emptyStats) : { ...emptyStats };
    stats.totalDraws += 1;

    const userDayKey = RedisKey.dashboard(activityId, `user:${date}`) + ':' + params.drawSource;
    const userIsNew = await redis.set(userDayKey, '1', 'EX', 86400 * 2, 'NX');
    if (userIsNew === 'OK' || userIsNew === true) {
      stats.totalUsers += 1;
    }

    if (params.isWon) {
      stats.totalWins += 1;
    }
    stats.winRate = stats.totalDraws > 0 ? stats.totalWins / stats.totalDraws : 0;

    stats.sourceBreakdown[params.drawSource] = (stats.sourceBreakdown[params.drawSource] || 0) + 1;

    if (params.prize) {
      const prizeId = params.prize.prizeId;
      if (!stats.prizeBreakdown[prizeId]) {
        stats.prizeBreakdown[prizeId] = {
          name: params.prize.prizeName,
          count: 0,
          stockUsed: 0,
        };
      }
      stats.prizeBreakdown[prizeId].count += 1;
      stats.prizeBreakdown[prizeId].stockUsed += 1;
    }

    if (params.isAnomaly) {
      stats.anomalyCount += 1;
    }

    if (params.deliveryStatus) {
      if (params.deliveryStatus === DeliveryStatus.PENDING || params.deliveryStatus === DeliveryStatus.PROCESSING) {
        stats.deliveryStats.pending += 1;
      } else if (params.deliveryStatus === DeliveryStatus.SUCCESS || params.deliveryStatus === DeliveryStatus.COMPENSATED) {
        stats.deliveryStats.success += 1;
      } else if (params.deliveryStatus === DeliveryStatus.FAILED) {
        stats.deliveryStats.failed += 1;
      }
    }

    await redis.set(key, JSON.stringify(stats));
  }

  async getDashboard(activityId: string, date?: string): Promise<DashboardStats | null> {
    const d = date || todayStr();
    const data = await redis.get(RedisKey.dashboard(activityId, d));
    return safeJsonParse<DashboardStats | null>(data, null);
  }

  async getDashboardRange(
    activityId: string,
    startDate: string,
    endDate: string
  ): Promise<DashboardStats[]> {
    const result: DashboardStats[] = [];
    const start = new Date(startDate);
    const end = new Date(endDate);

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dateStr = d.toISOString().slice(0, 10);
      const stats = await this.getDashboard(activityId, dateStr);
      if (stats) {
        result.push(stats);
      }
    }

    return result;
  }

  async getPendingReviewDraws(activityId: string): Promise<DrawRecord[]> {
    const { records } = await this.getActivityDrawRecords(activityId, 0, 200);
    return records.filter(
      (r) => r.requiresReview && (r.reviewStatus === 'pending' || !r.reviewStatus)
    );
  }

  async reviewDraw(
    drawId: string,
    reviewer: string,
    approved: boolean,
    remark?: string
  ): Promise<DrawRecord | null> {
    const record = await this.getDrawRecord(drawId);
    if (!record) return null;

    const updates: Partial<DrawRecord> = {
      reviewStatus: approved ? 'approved' : 'rejected',
      reviewer,
      reviewTime: now(),
      reviewRemark: remark,
      status: approved
        ? record.status === DrawStatus.WON_PENDING_REVIEW
          ? DrawStatus.WON_APPROVED
          : record.status
        : DrawStatus.WON_REJECTED,
    };

    logger.info(
      `Draw ${drawId} reviewed by ${reviewer}: approved=${approved}, remark=${remark}`
    );

    return this.updateDrawRecord(drawId, updates);
  }

  async incrementUserCounter(
    userId: string,
    activityId: string,
    type: 'draw' | 'win'
  ): Promise<number> {
    const date = todayStr();
    const key =
      type === 'draw'
        ? RedisKey.userDrawCount(userId, activityId, date)
        : RedisKey.userWinCount(userId, activityId, date);

    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, 86400 * 2);
    }
    return count;
  }
}

export const dataBroadcastService = new DataBroadcastService();
