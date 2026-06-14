export enum PlayType {
  WHEEL = 'wheel',
  GRID_9 = 'grid_9',
  GOLDEN_EGG = 'golden_egg',
  SCRATCH_CARD = 'scratch_card',
}

export enum PrizeType {
  COUPON = 'coupon',
  POINTS = 'points',
  PHYSICAL = 'physical',
  CONSOLATION = 'consolation',
}

export enum DrawSource {
  DAILY_FREE = 'daily_free',
  TASK = 'task',
  CONSUME = 'consume',
  POINTS_EXCHANGE = 'points_exchange',
}

export enum DrawStatus {
  PENDING = 'pending',
  WON_PENDING_REVIEW = 'won_pending_review',
  WON_AUDITING = 'won_auditing',
  WON_APPROVED = 'won_approved',
  WON_REJECTED = 'won_rejected',
  DELIVERING = 'delivering',
  DELIVERED = 'delivered',
  DELIVERY_FAILED = 'delivery_failed',
  CONSOLATION_AWARDED = 'consolation_awarded',
  NOT_WON = 'not_won',
  ROLLBACK = 'rollback',
}

export enum StockDeductMode {
  TOTAL = 'total',
  TIME_SLOT = 'time_slot',
  PRIZE_LEVEL = 'prize_level',
}

export enum QualificationMatchMode {
  AND = 'and',
  OR = 'or',
}

export enum GrayReleaseMode {
  USER_ID = 'user_id',
  USER_TAG = 'user_tag',
  USER_LEVEL = 'user_level',
  REGION = 'region',
  RATIO = 'ratio',
  CHANNEL = 'channel',
}

export enum DeliveryStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  SUCCESS = 'success',
  FAILED = 'failed',
  COMPENSATED = 'compensated',
}

export type Timestamp = number;
