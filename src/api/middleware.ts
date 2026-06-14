import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { ApiResponse } from '../types';
import { AppError, ErrorCodes, ErrorMessages } from '../types/errors';
import { logger } from '../config/logger';

export interface AuthenticatedRequest extends Request {
  traceId?: string;
  userId?: string;
  userContext?: {
    userId: string;
    deviceId?: string;
    ip?: string;
    userLevel?: number;
    userTags?: string[];
    region?: { province?: string; city?: string; district?: string };
    channel?: string;
  };
}

export function traceIdMiddleware(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  req.traceId = (req.headers['x-trace-id'] as string) || uuidv4();
  next();
}

export function authMockMiddleware(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  const userId = (req.headers['x-user-id'] as string) || req.body?.userId || 'anonymous_user';
  const deviceId = (req.headers['x-device-id'] as string) || req.body?.deviceId;
  const channel = (req.headers['x-channel'] as string) || req.body?.channel || 'default';
  const userLevel = parseInt((req.headers['x-user-level'] as string) || '1', 10);
  const userTags = (req.headers['x-user-tags'] as string)?.split(',') || req.body?.userTags || [];
  const province = (req.headers['x-province'] as string) || req.body?.province;

  const ip =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0] ||
    (req.connection?.remoteAddress as string) ||
    req.ip ||
    '127.0.0.1';

  req.userId = userId;
  req.userContext = {
    userId,
    deviceId,
    ip,
    userLevel,
    userTags,
    region: province ? { province } : undefined,
    channel,
  };

  next();
}

export function requestLoggerMiddleware(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const start = Date.now();
  logger.info(`--> ${req.method} ${req.path}`, {
    traceId: req.traceId,
    userId: req.userId,
    query: req.query,
    bodySize: JSON.stringify(req.body || {}).length,
  });

  const originalSend = res.send.bind(res);
  res.send = ((body: unknown) => {
    const duration = Date.now() - start;
    logger.info(`<-- ${req.method} ${req.path} ${res.statusCode} ${duration}ms`, {
      traceId: req.traceId,
      userId: req.userId,
    });
    return originalSend(body as any);
  }) as typeof res.send;

  next();
}

export function errorHandlerMiddleware(
  err: Error,
  req: AuthenticatedRequest,
  res: Response,
  _next: NextFunction
): void {
  let code: number;
  let message: string;
  let details: unknown;

  if (err instanceof AppError) {
    code = err.code;
    message = err.message;
    details = err.details;
  } else {
    code = ErrorCodes.SYSTEM_ERROR;
    message = ErrorMessages[ErrorCodes.SYSTEM_ERROR];
    details = err.message;
  }

  logger.error(`Request failed: ${req.method} ${req.path}`, {
    traceId: req.traceId,
    userId: req.userId,
    code,
    message,
    details,
    stack: err.stack,
  });

  const response: ApiResponse = {
    code,
    message,
    traceId: req.traceId,
  };

  if (details && req.app.get('env') === 'development') {
    (response as any).details = details;
  }

  const statusCode = code >= 50000 ? 500 : code >= 40000 ? 400 : 200;
  res.status(statusCode).json(response);
}

export function validationErrorHandler(
  _req: Request,
  res: Response,
  message: string,
  traceId?: string
): void {
  const response: ApiResponse = {
    code: ErrorCodes.PARAM_INVALID,
    message: message || ErrorMessages[ErrorCodes.PARAM_INVALID],
    traceId,
  };
  res.status(400).json(response);
}
