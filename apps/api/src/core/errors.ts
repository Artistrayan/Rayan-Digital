import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorDetail, ApiErrorResponse } from '../../../../packages/contracts/index.ts';
import { logStructured } from './logger.ts';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];

  constructor(statusCode: number, code: string, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  meta?: { page?: number; pageSize?: number; total?: number },
): void {
  res.status(statusCode).json({
    success: true,
    data,
    ...(meta ? { meta } : {}),
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = (req.headers['x-request-id'] as string | undefined) || undefined;

  if (err instanceof AppError) {
    const payload: ApiErrorResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
        ...(requestId ? { requestId } : {}),
      },
    };
    res.status(err.statusCode).json(payload);
    return;
  }

  if (err instanceof ZodError) {
    const details: ApiErrorDetail[] = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    const payload: ApiErrorResponse = {
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'داده‌های ورودی نامعتبر هستند.',
        details,
        ...(requestId ? { requestId } : {}),
      },
    };
    res.status(400).json(payload);
    return;
  }

  const pgCode = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  if (pgCode === '23505') {
    res.status(409).json({
      success: false,
      error: {
        code: 'CONFLICT',
        message: 'رکورد تکراری با این مشخصات از قبل وجود دارد.',
        ...(requestId ? { requestId } : {}),
      },
    } satisfies ApiErrorResponse);
    return;
  }
  if (pgCode === '23503') {
    res.status(400).json({
      success: false,
      error: {
        code: 'FOREIGN_KEY_VIOLATION',
        message: 'ارجاع به موجودیت مرتبط نامعتبر است.',
        ...(requestId ? { requestId } : {}),
      },
    } satisfies ApiErrorResponse);
    return;
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = rawMessage.replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_DATABASE_URL]');
  logStructured('error', 'api.unhandled_error', {
    requestId,
    method: req.method,
    path: req.originalUrl.split('?')[0],
    pgCode: pgCode || undefined,
    errorName: err instanceof Error ? err.name : typeof err,
    errorMessage: safeMessage,
  });
  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'خطای داخلی سرور رخ داد. لطفاً دوباره تلاش کنید.',
      ...(requestId ? { requestId } : {}),
    },
  } satisfies ApiErrorResponse);
}
