import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { appConfig } from '../../../../../packages/config/index.ts';
import { db, users } from '../../../../../packages/database/index.ts';
import {
  bootstrapAdminSchema,
  firebaseExchangeSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  updateProfileSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { getCookieOptions } from '../../core/crypto.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { createRateLimiter } from '../../core/rate-limit.ts';
import { requireAuth, type ApiRequest } from './middleware.ts';
import {
  bootstrapSuperAdmin,
  confirmPasswordReset,
  exchangeFirebaseToken,
  getSuperAdminClaimStatus,
  listUserSessions,
  loginWithPassword,
  registerUser,
  requestPasswordReset,
  revokeSessionById,
} from './service.ts';

export const authRouter = Router();

const authRateLimit = createRateLimiter({
  keyPrefix: 'auth',
  windowMs: 60_000,
  maxRequests: 25,
});

function isHttpsRequest(req: ApiRequest): boolean {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

authRouter.post('/register', authRateLimit, async (req: ApiRequest, res, next) => {
  try {
    const parsed = registerSchema.parse(req.body);
    const result = await registerUser(parsed, req);
    res.cookie(appConfig.sessionCookieName, result.sessionToken, getCookieOptions(isHttpsRequest(req)));
    sendSuccess(
      res,
      {
        user: result.user,
        permissions: result.permissions,
        csrfToken: result.csrfToken,
        sessionToken: result.sessionToken,
      },
      201,
    );
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authRateLimit, async (req: ApiRequest, res, next) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const result = await loginWithPassword(parsed, req);
    res.cookie(appConfig.sessionCookieName, result.sessionToken, getCookieOptions(isHttpsRequest(req)));
    sendSuccess(res, {
      user: result.user,
      permissions: result.permissions,
      csrfToken: result.csrfToken,
      sessionToken: result.sessionToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/firebase', authRateLimit, async (req: ApiRequest, res, next) => {
  try {
    const parsed = firebaseExchangeSchema.parse(req.body);
    const result = await exchangeFirebaseToken(parsed.idToken, req);
    res.cookie(appConfig.sessionCookieName, result.sessionToken, getCookieOptions(isHttpsRequest(req)));
    sendSuccess(res, {
      user: result.user,
      permissions: result.permissions,
      csrfToken: result.csrfToken,
      sessionToken: result.sessionToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    if (req.auth?.sessionId) {
      await revokeSessionById(req.auth.user.id, req.auth.sessionId, req);
    }
    res.clearCookie(appConfig.sessionCookieName, {
      ...getCookieOptions(isHttpsRequest(req)),
      maxAge: undefined,
    });
    sendSuccess(res, { loggedOut: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req: ApiRequest, res) => {
  sendSuccess(res, {
    user: req.auth!.user,
    permissions: req.auth!.permissions,
    csrfToken: req.auth!.csrfToken || null,
  });
});

authRouter.patch('/profile', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = updateProfileSchema.parse(req.body);
    const [updated] = await db
      .update(users)
      .set({
        ...(parsed.fullName !== undefined ? { fullName: parsed.fullName } : {}),
        ...(parsed.phone !== undefined ? { phone: parsed.phone || null } : {}),
        ...(parsed.bio !== undefined ? { bio: parsed.bio || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, req.auth!.user.id))
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        bio: users.bio,
        roleCode: users.roleCode,
        isActive: users.isActive,
        emailVerified: users.emailVerified,
        createdAt: users.createdAt,
      });

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'user.profile_updated',
      targetType: 'user',
      targetId: req.auth!.user.id,
      req,
    });

    sendSuccess(res, { user: updated });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/sessions', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const items = await listUserSessions(req.auth!.user.id, req.auth!.sessionId);
    sendSuccess(res, { sessions: items });
  } catch (err) {
    next(err);
  }
});

authRouter.delete('/sessions/:id', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const sessionId = Number(req.params.id);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه نشست نامعتبر است.');
    }
    await revokeSessionById(req.auth!.user.id, sessionId, req);
    sendSuccess(res, { revoked: true });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/password-reset/request', authRateLimit, async (req: ApiRequest, res, next) => {
  try {
    const parsed = passwordResetRequestSchema.parse(req.body);
    const data = await requestPasswordReset(parsed.email, req);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/password-reset/confirm', authRateLimit, async (req: ApiRequest, res, next) => {
  try {
    const parsed = passwordResetConfirmSchema.parse(req.body);
    const data = await confirmPasswordReset(parsed.token, parsed.newPassword, req);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

authRouter.get('/bootstrap-admin/status', async (_req, res, next) => {
  try {
    const status = await getSuperAdminClaimStatus();
    sendSuccess(res, status);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/bootstrap-admin', authRateLimit, requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = bootstrapAdminSchema.parse(req.body ?? {});
    const data = await bootstrapSuperAdmin(req.auth!.user.id, parsed.passcode, req);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});
