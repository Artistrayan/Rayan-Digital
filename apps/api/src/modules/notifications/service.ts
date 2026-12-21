import nodemailer from 'nodemailer';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { appConfig } from '../../../../../packages/config/index.ts';
import {
  db,
  emailVerificationTokens,
  notificationPreferences,
  notifications,
  users,
} from '../../../../../packages/database/index.ts';
import { generateOpaqueToken, sha256Hex } from '../../core/crypto.ts';
import { AppError } from '../../core/errors.ts';
import { logStructured } from '../../core/logger.ts';

export function isSmtpConfigured(): boolean {
  return Boolean(appConfig.smtp.host.trim() && appConfig.smtp.from.trim());
}

export function isSmsConfigured(): boolean {
  return Boolean(
    appConfig.sms.provider.trim() &&
      appConfig.sms.apiKey.trim() &&
      appConfig.sms.baseUrl.trim(),
  );
}

export async function sendRealEmail(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ status: 'sent' | 'failed' | 'skipped_unconfigured'; error?: string }> {
  if (!isSmtpConfigured()) {
    return {
      status: 'skipped_unconfigured',
      error: 'سرویس ایمیل SMTP پیکربندی نشده است (SMTP_HOST و SMTP_FROM تنظیم نیستند).',
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: appConfig.smtp.host,
      port: appConfig.smtp.port,
      secure: appConfig.smtp.secure,
      ...(appConfig.smtp.user
        ? {
            auth: {
              user: appConfig.smtp.user,
              pass: appConfig.smtp.pass,
            },
          }
        : {}),
    });

    await transporter.sendMail({
      from: appConfig.smtp.from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      ...(params.html ? { html: params.html } : {}),
    });

    return { status: 'sent' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    logStructured('error', 'notifications.email_failed', { to: params.to, error: message });
    return { status: 'failed', error: message };
  }
}

export async function sendRealSms(params: {
  to: string;
  message: string;
}): Promise<{ status: 'sent' | 'failed' | 'skipped_unconfigured'; error?: string }> {
  if (!isSmsConfigured()) {
    return {
      status: 'skipped_unconfigured',
      error: 'سرویس پیامک پیکربندی نشده است (SMS_PROVIDER/SMS_API_KEY/SMS_BASE_URL).',
    };
  }

  try {
    const res = await fetch(appConfig.sms.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${appConfig.sms.apiKey}`,
      },
      body: JSON.stringify({
        provider: appConfig.sms.provider,
        sender: appConfig.sms.sender,
        receptor: params.to,
        message: params.message,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        status: 'failed',
        error: `خطای سرویس پیامک (${res.status}): ${text.slice(0, 200)}`,
      };
    }

    return { status: 'sent' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMS delivery failed';
    logStructured('error', 'notifications.sms_failed', { to: params.to, error: message });
    return { status: 'failed', error: message };
  }
}

export async function getOrCreateNotificationPreferences(userId: number) {
  const [existing] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);

  if (existing) return existing;

  const [created] = await db
    .insert(notificationPreferences)
    .values({ userId })
    .onConflictDoNothing()
    .returning();

  if (created) return created;

  const [reloaded] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);

  return reloaded;
}

export async function createUserNotification(params: {
  userId: number;
  eventType: string;
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
  category?: 'order' | 'seller' | 'security';
}): Promise<void> {
  try {
    const prefs = await getOrCreateNotificationPreferences(params.userId);
    const [user] = await db
      .select({ id: users.id, email: users.email, phone: users.phone })
      .from(users)
      .where(eq(users.id, params.userId))
      .limit(1);

    if (!user) return;

    if (prefs.inAppEnabled) {
      await db.insert(notifications).values({
        userId: user.id,
        channel: 'in_app',
        eventType: params.eventType,
        title: params.title,
        body: params.body,
        metadata: params.metadata ?? {},
        deliveryStatus: 'delivered',
        sentAt: new Date(),
      });
    }

    const shouldEmail =
      (params.category === 'order' && prefs.emailOrderUpdates) ||
      (params.category === 'seller' && prefs.emailSellerUpdates) ||
      (params.category === 'security' && prefs.emailSecurityAlerts);

    if (shouldEmail && user.email) {
      const emailResult = await sendRealEmail({
        to: user.email,
        subject: params.title,
        text: params.body,
      });

      await db.insert(notifications).values({
        userId: user.id,
        channel: 'email',
        eventType: params.eventType,
        title: params.title,
        body: params.body,
        metadata: params.metadata ?? {},
        deliveryStatus: emailResult.status,
        deliveryError: emailResult.error ?? null,
        sentAt: emailResult.status === 'sent' ? new Date() : null,
      });
    }

    const shouldSms =
      (params.category === 'order' && prefs.smsOrderUpdates) ||
      (params.category === 'security' && prefs.smsSecurityAlerts);

    if (shouldSms && user.phone) {
      const smsResult = await sendRealSms({
        to: user.phone,
        message: `${params.title}\n${params.body}`.slice(0, 300),
      });

      await db.insert(notifications).values({
        userId: user.id,
        channel: 'sms',
        eventType: params.eventType,
        title: params.title,
        body: params.body,
        metadata: params.metadata ?? {},
        deliveryStatus: smsResult.status,
        deliveryError: smsResult.error ?? null,
        sentAt: smsResult.status === 'sent' ? new Date() : null,
      });
    }
  } catch (err) {
    logStructured('error', 'notifications.dispatch_failed', {
      userId: params.userId,
      eventType: params.eventType,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function notifyAdmins(params: {
  eventType: string;
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.roleCode, 'super_admin'));

    const adminRoleUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.roleCode, 'admin'));

    const uniqueIds = [...new Set([...admins, ...adminRoleUsers].map((u) => u.id))];
    for (const adminId of uniqueIds) {
      await createUserNotification({
        userId: adminId,
        eventType: params.eventType,
        title: params.title,
        body: params.body,
        metadata: params.metadata,
        category: 'security',
      });
    }
  } catch (err) {
    logStructured('warn', 'notifications.notify_admins_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function listUserNotifications(userId: number, limit = 50) {
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.channel, 'in_app')))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(100, Math.max(1, limit)));

  const unreadCount = rows.filter((r) => !r.readAt).length;
  return { notifications: rows, unreadCount };
}

export async function requestEmailVerification(userId: number): Promise<{
  emailDeliveryStatus: 'sent' | 'failed' | 'skipped_unconfigured';
  emailError?: string;
  alreadyVerified?: boolean;
}> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'کاربر یافت نشد.');
  }
  if (user.emailVerified) {
    return { emailDeliveryStatus: 'skipped_unconfigured', alreadyVerified: true };
  }

  const rawToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + appConfig.emailVerificationTtlHours * 3600 * 1000);

  await db.insert(emailVerificationTokens).values({
    userId: user.id,
    tokenHash,
    expiresAt,
  });

  const verifyUrl = `${appConfig.appUrl.replace(/\/+$/, '')}/?verifyEmailToken=${encodeURIComponent(rawToken)}`;
  const emailResult = await sendRealEmail({
    to: user.email,
    subject: 'تأیید آدرس ایمیل — Rayan Digital Market',
    text: `برای تأیید ایمیل حساب خود روی لینک زیر کلیک کنید (اعتبار ${appConfig.emailVerificationTtlHours} ساعت):\n${verifyUrl}`,
  });

  await db.insert(notifications).values({
    userId: user.id,
    channel: 'email',
    eventType: 'auth.email_verification',
    title: 'تأیید آدرس ایمیل',
    body: 'درخواست ارسال لینک تأیید ایمیل',
    deliveryStatus: emailResult.status,
    deliveryError: emailResult.error ?? null,
    sentAt: emailResult.status === 'sent' ? new Date() : null,
  });

  return {
    emailDeliveryStatus: emailResult.status,
    ...(emailResult.error ? { emailError: emailResult.error } : {}),
  };
}

export async function confirmEmailVerification(rawToken: string): Promise<{ verified: boolean }> {
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [consumed] = await tx
      .update(emailVerificationTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailVerificationTokens.tokenHash, tokenHash),
          isNull(emailVerificationTokens.usedAt),
          gt(emailVerificationTokens.expiresAt, now),
        ),
      )
      .returning();

    if (!consumed) {
      throw new AppError(400, 'INVALID_VERIFICATION_TOKEN', 'توکن تأیید ایمیل نامعتبر یا منقضی شده است.');
    }

    await tx
      .update(users)
      .set({ emailVerified: true, updatedAt: now })
      .where(eq(users.id, consumed.userId));

    return consumed;
  });

  return { verified: Boolean(updated) };
}
