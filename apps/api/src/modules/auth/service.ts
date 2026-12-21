import crypto from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { appConfig } from '../../../../../packages/config/index.ts';
import type { PermissionCode, RoleCode } from '../../../../../packages/contracts/index.ts';
import {
  db,
  passwordResetTokens,
  sessions,
  users,
  roles,
  userRoles,
} from '../../../../../packages/database/index.ts';
import { verifyFirebaseIdToken } from '../../../../../src/lib/firebase-admin.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { generateOpaqueToken, hashPassword, sha256Hex, verifyPassword } from '../../core/crypto.ts';
import { AppError } from '../../core/errors.ts';
import { assignRoleToUser, ensureRbacSeeded, getUserPermissions } from '../rbac/service.ts';
import { sendRealEmail } from '../notifications/service.ts';

export interface AuthenticatedContext {
  user: {
    id: number;
    uid: string;
    email: string;
    fullName: string;
    phone: string | null;
    bio: string | null;
    roleCode: RoleCode;
    isActive: boolean;
    emailVerified: boolean;
    createdAt: Date;
  };
  permissions: PermissionCode[];
  sessionId?: number;
  csrfToken?: string;
  authMethod: 'session' | 'firebase';
}

export function hasVerifiedFirebaseEmail(decoded: { email?: string; email_verified?: boolean }): decoded is { email: string; email_verified: true } {
  return decoded.email_verified === true && typeof decoded.email === 'string' && decoded.email.trim().length > 0;
}

function sanitizeUser(u: typeof users.$inferSelect) {
  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    bio: u.bio,
    roleCode: u.roleCode as RoleCode,
    isActive: u.isActive,
    emailVerified: u.emailVerified,
    createdAt: u.createdAt,
  };
}

async function createSessionForUser(userId: number, req: Request) {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = generateOpaqueToken(24);
  const expiresAt = new Date(Date.now() + appConfig.sessionTtlDays * 24 * 60 * 60 * 1000);

  const [session] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash,
      csrfToken,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      userAgent: req.headers['user-agent'] || null,
      expiresAt,
    })
    .returning();

  return { rawToken, csrfToken, session };
}

export async function registerUser(
  input: { email: string; password: string; fullName: string; phone?: string },
  req: Request,
) {
  await ensureRbacSeeded();
  const normalizedEmail = input.email.toLowerCase().trim();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw new AppError(409, 'EMAIL_EXISTS', 'کاربری با این ایمیل قبلاً ثبت‌نام کرده است.');
  }

  const passwordHash = await hashPassword(input.password);
  const uid = `local_${crypto.randomUUID()}`;

  const [created] = await db
    .insert(users)
    .values({
      uid,
      email: normalizedEmail,
      passwordHash,
      fullName: input.fullName.trim(),
      phone: input.phone?.trim() || null,
      roleCode: 'customer',
      isActive: true,
      emailVerified: false,
      lastLoginAt: new Date(),
    })
    .returning();

  await assignRoleToUser(created.id, 'customer', null);
  const { rawToken, csrfToken, session } = await createSessionForUser(created.id, req);
  const permissions = await getUserPermissions(created.id, created.roleCode);

  await recordAuditLog({
    actorUserId: created.id,
    action: 'auth.register',
    targetType: 'user',
    targetId: created.id,
    metadata: { email: created.email },
    req,
  });

  return {
    user: sanitizeUser(created),
    permissions,
    sessionToken: rawToken,
    csrfToken,
    sessionId: session.id,
  };
}

export async function loginWithPassword(
  input: { email: string; password: string },
  req: Request,
) {
  await ensureRbacSeeded();
  const normalizedEmail = input.email.toLowerCase().trim();

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!user || !user.passwordHash) {
    await recordAuditLog({
      actorUserId: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: normalizedEmail,
      metadata: { reason: 'invalid_credentials' },
      req,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'ایمیل یا رمز عبور اشتباه است.');
  }

  if (!user.isActive) {
    throw new AppError(403, 'ACCOUNT_DISABLED', 'حساب کاربری غیرفعال شده است.');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    await recordAuditLog({
      actorUserId: user.id,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: user.id,
      metadata: { reason: 'wrong_password' },
      req,
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'ایمیل یا رمز عبور اشتباه است.');
  }

  await db
    .update(users)
    .set({ lastLoginAt: new Date(), updatedAt: new Date() })
    .where(eq(users.id, user.id));

  const { rawToken, csrfToken, session } = await createSessionForUser(user.id, req);
  const permissions = await getUserPermissions(user.id, user.roleCode);

  await recordAuditLog({
    actorUserId: user.id,
    action: 'auth.login_success',
    targetType: 'session',
    targetId: session.id,
    req,
  });

  return {
    user: sanitizeUser(user),
    permissions,
    sessionToken: rawToken,
    csrfToken,
    sessionId: session.id,
  };
}

export async function exchangeFirebaseToken(idToken: string, req: Request) {
  await ensureRbacSeeded();
  let decoded;
  try {
    decoded = await verifyFirebaseIdToken(idToken);
  } catch {
    throw new AppError(401, 'INVALID_FIREBASE_TOKEN', 'توکن احراز هویت گوگل/فایربیس معتبر نیست.');
  }

  if (!hasVerifiedFirebaseEmail(decoded)) {
    throw new AppError(403, 'FIREBASE_EMAIL_NOT_VERIFIED', 'برای ورود با فایربیس، ابتدا ایمیل حساب خود را تأیید کنید.');
  }

  const email = decoded.email.toLowerCase().trim();
  const fullName = decoded.name?.trim() || email.split('@')[0] || 'کاربر رایان مارکت';

  const [existingByEmail] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  let userRow: typeof users.$inferSelect;
  if (existingByEmail) {
    const clearUnverifiedPassword = Boolean(!existingByEmail.emailVerified && existingByEmail.passwordHash);
    userRow = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(users)
        .set({
          uid: decoded.uid,
          emailVerified: true,
          ...(clearUnverifiedPassword ? { passwordHash: null } : {}),
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(users.id, existingByEmail.id))
        .returning();

      if (clearUnverifiedPassword) {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, existingByEmail.id), isNull(sessions.revokedAt)));
      }
      return updated;
    });
  } else {
    const [inserted] = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email,
        fullName,
        roleCode: 'customer',
        emailVerified: Boolean(decoded.email_verified),
        isActive: true,
        lastLoginAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();
    userRow = inserted;
    await assignRoleToUser(
      userRow.id,
      'customer',
      null,
    );
  }

  if (!userRow.isActive) {
    throw new AppError(403, 'ACCOUNT_DISABLED', 'حساب کاربری غیرفعال شده است.');
  }

  const { rawToken, csrfToken, session } = await createSessionForUser(userRow.id, req);
  const permissions = await getUserPermissions(userRow.id, userRow.roleCode);

  await recordAuditLog({
    actorUserId: userRow.id,
    action: 'auth.firebase_exchange',
    targetType: 'session',
    targetId: session.id,
    req,
  });

  return {
    user: sanitizeUser(userRow),
    permissions,
    sessionToken: rawToken,
    csrfToken,
    sessionId: session.id,
  };
}

export async function resolveSessionFromToken(rawToken: string): Promise<AuthenticatedContext | null> {
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();

  const [row] = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);

  if (!row || !row.user.isActive) {
    return null;
  }

  const permissions = await getUserPermissions(row.user.id, row.user.roleCode);

  return {
    user: sanitizeUser(row.user),
    permissions,
    sessionId: row.session.id,
    csrfToken: row.session.csrfToken,
    authMethod: 'session',
  };
}

export async function resolveFirebaseBearer(idToken: string): Promise<AuthenticatedContext | null> {
  try {
    await ensureRbacSeeded();
    const decoded = await verifyFirebaseIdToken(idToken);
    if (!hasVerifiedFirebaseEmail(decoded)) return null;

    const email = decoded.email.toLowerCase().trim();
    const fullName = decoded.name?.trim() || email.split('@')[0] || 'کاربر';

    const [existingByEmail] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    let userRow: typeof users.$inferSelect;
    if (existingByEmail) {
      const clearUnverifiedPassword = Boolean(!existingByEmail.emailVerified && existingByEmail.passwordHash);
      userRow = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(users)
          .set({
            uid: decoded.uid,
            emailVerified: true,
            ...(clearUnverifiedPassword ? { passwordHash: null } : {}),
            lastLoginAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(users.id, existingByEmail.id))
          .returning();

        if (clearUnverifiedPassword) {
          await tx
            .update(sessions)
            .set({ revokedAt: new Date() })
            .where(and(eq(sessions.userId, existingByEmail.id), isNull(sessions.revokedAt)));
        }
        return updated;
      });
    } else {
      const [inserted] = await db
        .insert(users)
        .values({
          uid: decoded.uid,
          email,
          fullName,
          roleCode: 'customer',
          emailVerified: true,
          isActive: true,
          lastLoginAt: new Date(),
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: { email, lastLoginAt: new Date(), updatedAt: new Date() },
        })
        .returning();
      userRow = inserted;
      await assignRoleToUser(userRow.id, 'customer', null);
    }

    if (!userRow.isActive) return null;
    const permissions = await getUserPermissions(userRow.id, userRow.roleCode);

    return {
      user: sanitizeUser(userRow),
      permissions,
      authMethod: 'firebase',
    };
  } catch {
    return null;
  }
}

export async function listUserSessions(userId: number, currentSessionId?: number) {
  const rows = await db
    .select({
      id: sessions.id,
      ipAddress: sessions.ipAddress,
      userAgent: sessions.userAgent,
      expiresAt: sessions.expiresAt,
      revokedAt: sessions.revokedAt,
      createdAt: sessions.createdAt,
    })
    .from(sessions)
    .where(eq(sessions.userId, userId));

  return rows.map((r) => ({
    ...r,
    isCurrent: r.id === currentSessionId,
    isActive: !r.revokedAt && r.expiresAt > new Date(),
  }));
}

export async function revokeSessionById(userId: number, sessionId: number, req: Request): Promise<void> {
  const [target] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .limit(1);

  if (!target) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'نشست مورد نظر یافت نشد.');
  }

  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(eq(sessions.id, sessionId));

  await recordAuditLog({
    actorUserId: userId,
    action: 'auth.session_revoked',
    targetType: 'session',
    targetId: sessionId,
    req,
  });
}

export async function requestPasswordReset(email: string, req: Request) {
  const normalized = email.toLowerCase().trim();
  const [user] = await db.select().from(users).where(eq(users.email, normalized)).limit(1);

  if (!user) {
    return { issued: true, message: 'در صورت وجود حساب با این ایمیل، دستورالعمل بازیابی صادر شد.' };
  }

  const rawToken = generateOpaqueToken(24);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + appConfig.passwordResetTtlMinutes * 60 * 1000);

  await db.insert(passwordResetTokens).values({
    userId: user.id,
    tokenHash,
    expiresAt,
  });

  const resetUrl = `${appConfig.appUrl.replace(/\/+$/, '')}/?resetPasswordToken=${encodeURIComponent(rawToken)}`;
  const emailResult = await sendRealEmail({
    to: user.email,
    subject: 'بازیابی رمز عبور — Rayan Digital Market',
    text: `برای تنظیم رمز عبور جدید روی لینک زیر کلیک کنید (اعتبار ${appConfig.passwordResetTtlMinutes} دقیقه):\n${resetUrl}`,
  });

  await recordAuditLog({
    actorUserId: user.id,
    action: 'auth.password_reset_requested',
    targetType: 'user',
    targetId: user.id,
    metadata: { emailDeliveryStatus: emailResult.status },
    req,
  });

  return {
    issued: true,
    emailDeliveryStatus: emailResult.status,
    message:
      emailResult.status === 'sent'
        ? 'در صورت وجود حساب با این ایمیل، لینک بازیابی رمز عبور ارسال شد.'
        : emailResult.status === 'failed'
          ? 'توکن بازیابی صادر شد، اما ارسال ایمیل از طریق SMTP با خطا مواجه شد.'
          : 'توکن بازیابی رمز عبور صادر شد. برای ارسال ایمیل واقعی، سرویس SMTP را پیکربندی کنید.',
    ...(appConfig.nodeEnv !== 'production' ? { developmentResetToken: rawToken } : {}),
  };
}

export async function confirmPasswordReset(token: string, newPassword: string, req: Request) {
  const tokenHash = sha256Hex(token);
  const now = new Date();

  const [record] = await db
    .select()
    .from(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.tokenHash, tokenHash),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, now),
      ),
    )
    .limit(1);

  if (!record) {
    throw new AppError(400, 'INVALID_RESET_TOKEN', 'توکن بازیابی نامعتبر یا منقضی شده است.');
  }

  const newHash = await hashPassword(newPassword);

  await db.transaction(async (tx) => {
    // Consume the token with a conditional write first. Concurrent reset
    // requests serialize on this row; only one can observe an unused token.
    const [consumed] = await tx
      .update(passwordResetTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(passwordResetTokens.id, record.id),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, now),
        ),
      )
      .returning({ id: passwordResetTokens.id });

    if (!consumed) {
      throw new AppError(400, 'INVALID_RESET_TOKEN', 'توکن بازیابی نامعتبر یا قبلاً استفاده شده است.');
    }

    await tx
      .update(users)
      .set({ passwordHash: newHash, updatedAt: new Date() })
      .where(eq(users.id, record.userId));

    await tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(eq(sessions.userId, record.userId), isNull(sessions.revokedAt)));
  });

  await recordAuditLog({
    actorUserId: record.userId,
    action: 'auth.password_reset_completed',
    targetType: 'user',
    targetId: record.userId,
    req,
  });

  return { reset: true };
}

export async function bootstrapSuperAdmin(userId: number, passcode: string | undefined, req: Request) {
  await ensureRbacSeeded();

  const configuredPasscode = process.env['ADMIN_BOOTSTRAP_PASSCODE']?.trim();
  if (!configuredPasscode || configuredPasscode.length < 16 || !appConfig.platformAdminEmail) {
    throw new AppError(503, 'ADMIN_BOOTSTRAP_NOT_CONFIGURED', 'راه‌اندازی امن مدیر ارشد پیکربندی نشده است.');
  }

  if (!passcode || passcode.length !== configuredPasscode.length) {
    throw new AppError(403, 'INVALID_BOOTSTRAP_PASSCODE', 'کد راه‌اندازی مدیر ارشد معتبر نیست.');
  }
  const passcodeMatches = crypto.timingSafeEqual(Buffer.from(passcode), Buffer.from(configuredPasscode));
  if (!passcodeMatches) {
    throw new AppError(403, 'INVALID_BOOTSTRAP_PASSCODE', 'کد راه‌اندازی مدیر ارشد معتبر نیست.');
  }

  await db.transaction(async (tx) => {
    // Serialize the one-time claim across application instances.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(73190421, 1)`);

    const [existingAdmin] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.roleCode, 'super_admin'))
      .limit(1);
    if (existingAdmin) {
      throw new AppError(409, 'ADMIN_ALREADY_CLAIMED', 'مدیر ارشد کل قبلاً ثبت شده است.');
    }

    const [bootstrapUser] = await tx
      .select({ id: users.id, email: users.email, emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (
      !bootstrapUser ||
      !bootstrapUser.emailVerified ||
      bootstrapUser.email.toLowerCase() !== appConfig.platformAdminEmail
    ) {
      throw new AppError(403, 'BOOTSTRAP_EMAIL_NOT_ALLOWED', 'این حساب ایمیل تأییدشده مجاز برای راه‌اندازی مدیر ارشد نیست.');
    }

    const [superAdminRole] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.code, 'super_admin'))
      .limit(1);
    if (!superAdminRole) {
      throw new Error('The super_admin RBAC role has not been seeded.');
    }

    await tx
      .update(users)
      .set({ roleCode: 'super_admin', updatedAt: new Date() })
      .where(eq(users.id, userId));

    await tx
      .insert(userRoles)
      .values({ userId, roleId: superAdminRole.id, assignedBy: userId })
      .onConflictDoNothing();
  });

  await recordAuditLog({
    actorUserId: userId,
    action: 'rbac.super_admin_bootstrapped',
    targetType: 'user',
    targetId: userId,
    req,
  });

  const permissions = await getUserPermissions(userId, 'super_admin');
  return { roleCode: 'super_admin' as const, permissions };
}

export async function getSuperAdminClaimStatus() {
  const existingAdmins = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.roleCode, 'super_admin'))
    .limit(1);

  return {
    claimed: existingAdmins.length > 0,
    configured: Boolean(
      appConfig.platformAdminEmail &&
      process.env['ADMIN_BOOTSTRAP_PASSCODE']?.trim() &&
      (process.env['ADMIN_BOOTSTRAP_PASSCODE']?.trim().length || 0) >= 16,
    ),
  };
}
