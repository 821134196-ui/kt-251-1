import {
  PlayType,
  PrizeType,
  DrawSource,
  DrawStatus,
  StockDeductMode,
  QualificationMatchMode,
  GrayReleaseMode,
  DeliveryStatus,
  Timestamp,
} from './enums';

export interface UserContext {
  userId: string;
  deviceId?: string;
  ip?: string;
  userLevel?: number;
  userTags?: string[];
  region?: {
    province?: string;
    city?: string;
    district?: string;
  };
  channel?: string;
}

export interface ActivityTimeRange {
  startTime: Timestamp;
  endTime: Timestamp;
}

export interface GrayRule {
  mode: GrayReleaseMode;
  userIds?: string[];
  userTags?: string[];
  userLevels?: number[];
  regions?: string[];
  channels?: string[];
  ratio?: number;
}

export interface QualificationRule {
  matchMode: QualificationMatchMode;
  requiredTags?: string[];
  minLevel?: number;
  maxLevel?: number;
  allowedRegions?: string[];
  blockedRegions?: string[];
  extraConditions?: Record<string, unknown>;
}

export interface PrizeConfig {
  prizeId: string;
  prizeName: string;
  prizeType: PrizeType;
  prizeLevel: number;
  probability: number;
  totalStock: number;
  remainingStock: number;
  value?: number;
  imageUrl?: string;
  description?: string;
  couponTemplateId?: string;
  pointsAmount?: number;
  requiresReview: boolean;
  consolationIfFailed?: boolean;
  attributes?: Record<string, unknown>;
}

export interface TimeSlotStock {
  slotId: string;
  startTime: Timestamp;
  endTime: Timestamp;
  stockByPrizeId: Record<string, number>;
}

export interface PrizePoolConfig {
  poolId: string;
  poolName: string;
  stockDeductMode: StockDeductMode;
  prizes: PrizeConfig[];
  timeSlotStocks?: TimeSlotStock[];
  guaranteeCount?: number;
  guaranteePrizeIds?: string[];
  dynamicProbabilityRules?: DynamicProbabilityRule[];
  notWonProbability?: number;
}

export interface DynamicProbabilityRule {
  ruleId: string;
  triggerCondition: {
    type: 'consecutive_not_won' | 'total_draws' | 'time_range';
    threshold?: number;
    timeRange?: ActivityTimeRange;
  };
  adjustments: {
    prizeId: string;
    multiplier: number;
    fixedProbability?: number;
  }[];
}

export interface DailyFreeCount {
  count: number;
  resetHour: number;
}

export interface DrawSourceRule {
  source: DrawSource;
  enabled: boolean;
  dailyFree?: DailyFreeCount;
  consumeAmount?: number;
  exchangePoints?: number;
}

export interface DrawAccountRule {
  activityId: string;
  sourceRules: DrawSourceRule[];
  maxDailyDraws?: number;
  maxTotalDraws?: number;
}

export interface ActivityConfig {
  activityId: string;
  activityName: string;
  playType: PlayType;
  status: 'draft' | 'online' | 'offline' | 'paused';
  timeRange: ActivityTimeRange;
  channels: string[];
  grayRules?: GrayRule[];
  qualificationRule?: QualificationRule;
  prizePoolId: string;
  accountRule: DrawAccountRule;
  riskRuleId: string;
  consolationPrize?: {
    enabled: boolean;
    prizeId?: string;
    fallbackType: PrizeType;
    fallbackValue: number;
  };
  deliveryRuleId: string;
  templateConfig?: Record<string, unknown>;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface RiskControlRule {
  ruleId: string;
  frequencyControl: {
    maxDrawsPerMinute?: number;
    maxDrawsPerHour?: number;
    maxDrawsPerDay?: number;
    maxWinsPerDay?: number;
    maxPrizeLevelPerDay?: number;
  };
  deviceFingerprintCheck: boolean;
  ipCheck: boolean;
  maxDevicesPerUser?: number;
  maxAccountsPerIp?: number;
  enableBlacklist: boolean;
  anomalyDetection: {
    enabled: boolean;
    winRateThreshold?: number;
    consecutiveWinsThreshold?: number;
    highValuePrizeReview?: boolean;
    minPrizeLevelForReview?: number;
  };
  manualReviewHook?: {
    webhookUrl?: string;
    notifyEmails?: string[];
  };
}

export interface DrawCountAccount {
  userId: string;
  activityId: string;
  totalDraws: number;
  totalWins: number;
  consecutiveNotWins: number;
  consecutiveWins: number;
  lastDrawTime?: Timestamp;
  sourceBalances: Record<DrawSource, number>;
  dailyStats: {
    date: string;
    draws: number;
    wins: number;
    freeDrawsUsed: number;
  };
}

export interface DrawRecord {
  drawId: string;
  idempotentKey: string;
  userId: string;
  activityId: string;
  playType: PlayType;
  drawSource: DrawSource;
  status: DrawStatus;
  prizeId?: string;
  prizeName?: string;
  prizeType?: PrizeType;
  prizeLevel?: number;
  isWon: boolean;
  isGuarantee: boolean;
  isConsolation: boolean;
  riskFlags: string[];
  requiresReview: boolean;
  reviewStatus?: 'pending' | 'approved' | 'rejected';
  reviewer?: string;
  reviewTime?: Timestamp;
  reviewRemark?: string;
  deliveryStatus?: DeliveryStatus;
  deliveryTime?: Timestamp;
  deliveryResult?: Record<string, unknown>;
  compensationStatus?: 'none' | 'pending' | 'success' | 'failed';
  userContextSnapshot?: UserContext;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DeliveryTask {
  taskId: string;
  drawId: string;
  userId: string;
  prizeId: string;
  prizeType: PrizeType;
  status: DeliveryStatus;
  retryCount: number;
  maxRetryCount: number;
  nextRetryTime?: Timestamp;
  deliveryPayload: Record<string, unknown>;
  deliveryResult?: Record<string, unknown>;
  errorMessage?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BlacklistEntry {
  entityType: 'user_id' | 'device_id' | 'ip';
  entityValue: string;
  reason: string;
  operator: string;
  expireTime?: Timestamp;
  createdAt: Timestamp;
}

export interface BroadcastItem {
  id: string;
  activityId: string;
  userId: string;
  userDisplayName: string;
  prizeName: string;
  prizeLevel: number;
  playType: PlayType;
  timestamp: Timestamp;
}

export interface DashboardStats {
  activityId: string;
  date: string;
  totalDraws: number;
  totalUsers: number;
  totalWins: number;
  winRate: number;
  prizeBreakdown: Record<string, { name: string; count: number; stockUsed: number }>;
  sourceBreakdown: Record<DrawSource, number>;
  deliveryStats: {
    pending: number;
    success: number;
    failed: number;
  };
  anomalyCount: number;
}

export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data?: T;
  traceId?: string;
}

export interface DrawRequest {
  activityId: string;
  idempotentKey: string;
  drawSource: DrawSource;
  userContext: UserContext;
}

export interface DrawResult {
  drawId: string;
  isWon: boolean;
  isGuarantee: boolean;
  isConsolation: boolean;
  prizeId?: string;
  prizeName?: string;
  prizeType?: PrizeType;
  prizeLevel?: number;
  status: DrawStatus;
  requiresReview: boolean;
  remainingDraws: Record<DrawSource, number>;
  todayDraws: number;
  consecutiveNotWins: number;
}
