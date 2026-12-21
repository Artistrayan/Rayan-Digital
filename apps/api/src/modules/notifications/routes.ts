import { Router } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import {
  db,
  notificationPreferences,
  notifications,
} from '../../../../../packages/database/index.ts';
import {
  emailVerificationConfirmSchema,
  notificationPreferencesSchema,
} from '../../../../../packages/validation/index.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, type ApiRequest } from '../auth/middleware.ts';
import {
  confirmEmailVerification,
  getOrCreateNotificationPreferences,
  isSmsConfigured,
  isSmtpConfigured,
  listUserNotifications,
  requestEmailVerification,
} from './service.ts';

export const notificationsRouter = Router();

notificationsRouter.get('/status', requireAuth, async (_req, res) => {
  sendSuccess(res, {
    inApp: true,
    emailConfigured: isSmtpConfigured(),
    smsConfigured: isSmsConfigured(),
  });
});

notificationsRouter.get('/', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const data = await listUserNotifications(req.auth!.user.id, limit);
    sendSuccess(res, {
      ...data,
      channels: {
        emailConfigured: isSmtpConfigured(),
        smsConfigured: isSmsConfigured(),
      },
    });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch('/:id/read', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه اعلان نامعتبر است.');
    }

    const [updated] = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.auth!.user.id)))
      .returning();

    if (!updated) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'اعلان یافت نشد.');
    }

    sendSuccess(res, { notification: updated });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.post('/read-all', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.userId, req.auth!.user.id),
          eq(notifications.channel, 'in_app'),
          isNull(notifications.readAt),
        ),
      );
    sendSuccess(res, { markedAllRead: true });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.get('/preferences', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const preferences = await getOrCreateNotificationPreferences(req.auth!.user.id);
    sendSuccess(res, { preferences });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch('/preferences', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = notificationPreferencesSchema.parse(req.body);
    await getOrCreateNotificationPreferences(req.auth!.user.id);
    const [updated] = await db
      .update(notificationPreferences)
      .set({
        ...(parsed.emailOrderUpdates !== undefined ? { emailOrderUpdates: parsed.emailOrderUpdates } : {}),
        ...(parsed.emailSellerUpdates !== undefined ? { emailSellerUpdates: parsed.emailSellerUpdates } : {}),
        ...(parsed.emailSecurityAlerts !== undefined ? { emailSecurityAlerts: parsed.emailSecurityAlerts } : {}),
        ...(parsed.smsOrderUpdates !== undefined ? { smsOrderUpdates: parsed.smsOrderUpdates } : {}),
        ...(parsed.smsSecurityAlerts !== undefined ? { smsSecurityAlerts: parsed.smsSecurityAlerts } : {}),
        ...(parsed.inAppEnabled !== undefined ? { inAppEnabled: parsed.inAppEnabled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(notificationPreferences.userId, req.auth!.user.id))
      .returning();

    sendSuccess(res, { preferences: updated });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.post('/email-verification/request', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const result = await requestEmailVerification(req.auth!.user.id);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

notificationsRouter.post('/email-verification/confirm', async (req, res, next) => {
  try {
    const parsed = emailVerificationConfirmSchema.parse(req.body);
    const result = await confirmEmailVerification(parsed.token);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});
