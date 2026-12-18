import type { NextFunction, Request, Response } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';
import type { PermissionCode } from '../../../../../packages/contracts/index.ts';
import { AppError } from '../../core/errors.ts';
import {
  resolveFirebaseBearer,
  resolveSessionFromToken,
  type AuthenticatedContext,
} from './service.ts';

export interface ApiRequest extends Request {
  auth?: AuthenticatedContext;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function checkOriginMatchesHost(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostHeader = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || req.headers.host;
    if (!hostHeader) return false;
    return parsedOrigin.host === hostHeader;
  } catch {
    return false;
  }
}

export async function authenticateOptional(req: ApiRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      if (token) {
        const sessionCtx = await resolveSessionFromToken(token);
        if (sessionCtx) {
          req.auth = sessionCtx;
          next();
          return;
        }
        const firebaseCtx = await resolveFirebaseBearer(token);
        if (firebaseCtx) {
          req.auth = firebaseCtx;
          next();
          return;
        }
      }
    }

    const cookieToken = req.cookies?.[appConfig.sessionCookieName] as string | undefined;
    if (cookieToken) {
      const sessionCtx = await resolveSessionFromToken(cookieToken);
      if (sessionCtx) {
        req.auth = sessionCtx;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(req: ApiRequest, res: Response, next: NextFunction): Promise<void> {
  await authenticateOptional(req, res, (err) => {
    if (err) {
      next(err);
      return;
    }
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHORIZED', 'برای انجام این عملیات باید وارد حساب کاربری شوید.'));
      return;
    }

    // Enforce CSRF check on mutating requests authenticated via cookie (not Bearer)
    const usedBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
    if (!usedBearer && MUTATING_METHODS.has(req.method.toUpperCase())) {
      const csrfHeader = req.headers['x-csrf-token'];
      const hasValidCsrf =
        typeof csrfHeader === 'string' &&
        req.auth.csrfToken &&
        csrfHeader === req.auth.csrfToken;
      const hasSameOriginAndCustomHeader =
        checkOriginMatchesHost(req) && req.headers['x-requested-with'] === 'XMLHttpRequest';

      if (!hasValidCsrf && !hasSameOriginAndCustomHeader) {
        next(new AppError(403, 'CSRF_INVALID', 'توکن امنیتی CSRF نامعتبر است.'));
        return;
      }
    }

    next();
  });
}

export function requirePermission(...required: PermissionCode[]) {
  return (req: ApiRequest, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHORIZED', 'احراز هویت الزامی است.'));
      return;
    }
    const permSet = new Set(req.auth.permissions);
    const hasAll = required.every((p) => permSet.has(p));
    if (!hasAll) {
      next(new AppError(403, 'FORBIDDEN', 'شما مجوز دسترسی به این بخش را ندارید.'));
      return;
    }
    next();
  };
}
