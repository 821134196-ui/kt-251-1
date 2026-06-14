export class AppError extends Error {
  public readonly code: number;
  public readonly details?: unknown;

  constructor(code: number, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ErrorCodes {
  static readonly SUCCESS = 0;
  static readonly SYSTEM_ERROR = 50000;
  static readonly PARAM_INVALID = 40000;
  static readonly ACTIVITY_NOT_FOUND = 40401;
  static readonly ACTIVITY_NOT_STARTED = 40301;
  static readonly ACTIVITY_ENDED = 40302;
  static readonly ACTIVITY_NOT_ONLINE = 40303;
  static readonly CHANNEL_NOT_ALLOWED = 40304;
  static readonly GRAY_NOT_ALLOWED = 40305;
  static readonly QUALIFICATION_NOT_MET = 40306;
  static readonly INSUFFICIENT_DRAW_COUNT = 40307;
  static readonly DAILY_LIMIT_EXCEEDED = 40308;
  static readonly TOTAL_LIMIT_EXCEEDED = 40309;
  static readonly RISK_FREQUENCY_EXCEEDED = 40310;
  static readonly BLACKLISTED = 40311;
  static readonly IDEMPOTENT_DUPLICATE = 40901;
  static readonly STOCK_INSUFFICIENT = 40902;
  static readonly LOCK_ACQUIRE_FAILED = 40903;
  static readonly DELIVERY_FAILED = 50001;
  static readonly REVIEW_REJECTED = 40312;
}

export const ErrorMessages: Record<number, string> = {
  [ErrorCodes.SUCCESS]: 'success',
  [ErrorCodes.SYSTEM_ERROR]: '系统错误',
  [ErrorCodes.PARAM_INVALID]: '参数错误',
  [ErrorCodes.ACTIVITY_NOT_FOUND]: '活动不存在',
  [ErrorCodes.ACTIVITY_NOT_STARTED]: '活动未开始',
  [ErrorCodes.ACTIVITY_ENDED]: '活动已结束',
  [ErrorCodes.ACTIVITY_NOT_ONLINE]: '活动未上线',
  [ErrorCodes.CHANNEL_NOT_ALLOWED]: '渠道不允许参与',
  [ErrorCodes.GRAY_NOT_ALLOWED]: '未在灰度范围内',
  [ErrorCodes.QUALIFICATION_NOT_MET]: '不符合参与资格',
  [ErrorCodes.INSUFFICIENT_DRAW_COUNT]: '抽奖次数不足',
  [ErrorCodes.DAILY_LIMIT_EXCEEDED]: '每日抽奖次数已达上限',
  [ErrorCodes.TOTAL_LIMIT_EXCEEDED]: '总抽奖次数已达上限',
  [ErrorCodes.RISK_FREQUENCY_EXCEEDED]: '抽奖频率过高，请稍后再试',
  [ErrorCodes.BLACKLISTED]: '已被加入黑名单，无法参与',
  [ErrorCodes.IDEMPOTENT_DUPLICATE]: '重复请求',
  [ErrorCodes.STOCK_INSUFFICIENT]: '奖品库存不足',
  [ErrorCodes.LOCK_ACQUIRE_FAILED]: '系统繁忙，请稍后再试',
  [ErrorCodes.DELIVERY_FAILED]: '奖品发放失败',
  [ErrorCodes.REVIEW_REJECTED]: '审核未通过',
};

export function throwAppError(code: number, details?: unknown): never {
  throw new AppError(code, ErrorMessages[code] || '未知错误', details);
}
