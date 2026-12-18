import { Router } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import {
  auditLogs,
  db,
  disputes,
  orderItems,
  orders,
  paymentTransactions,
  payoutRequests,
  products,
  refundRequests,
  sellers,
  users,
} from '../../../../../packages/database/index.ts';
import {
  adminRefundActionSchema,
  adminUpdateUserRoleSchema,
  disputeResolveSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { adminApproveRefund } from '../orders/service.ts';
import { assignRoleToUser, listRolesWithPermissions } from '../rbac/service.ts';

export const adminRouter = Router();

adminRouter.use(requireAuth);

adminRouter.get('/overview', requirePermission('admin:audit_read'), async (_req, res, next) => {
  try {
    const [[userCnt], [sellerCnt], [productCnt], [orderCnt], [pendingSellers], [pendingProducts], [pendingPayouts], [openDisputes]] =
      await Promise.all([
        db.select({ c: sql<string>`count(*)` }).from(users),
        db.select({ c: sql<string>`count(*)` }).from(sellers),
        db.select({ c: sql<string>`count(*)` }).from(products),
        db.select({ c: sql<string>`count(*)` }).from(orders),
        db.select({ c: sql<string>`count(*)` }).from(sellers).where(eq(sellers.status, 'pending_review')),
        db.select({ c: sql<string>`count(*)` }).from(products).where(eq(products.status, 'pending_review')),
        db.select({ c: sql<string>`count(*)` }).from(payoutRequests).where(eq(payoutRequests.status, 'pending')),
        db.select({ c: sql<string>`count(*)` }).from(disputes).where(eq(disputes.status, 'open')),
      ]);

    sendSuccess(res, {
      metrics: {
        usersCount: Number(userCnt?.c || 0),
        sellersCount: Number(sellerCnt?.c || 0),
        productsCount: Number(productCnt?.c || 0),
        ordersCount: Number(orderCnt?.c || 0),
        pendingSellersCount: Number(pendingSellers?.c || 0),
        pendingProductsCount: Number(pendingProducts?.c || 0),
        pendingPayoutsCount: Number(pendingPayouts?.c || 0),
        openDisputesCount: Number(openDisputes?.c || 0),
      },
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/users', requirePermission('admin:users_manage'), async (_req, res, next) => {
  try {
    const list = await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        roleCode: users.roleCode,
        isActive: users.isActive,
        emailVerified: users.emailVerified,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt))
      .limit(100);

    sendSuccess(res, { users: list });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id/role', requirePermission('admin:rbac_manage'), async (req: ApiRequest, res, next) => {
  try {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه کاربر نامعتبر است.');
    }
    const parsed = adminUpdateUserRoleSchema.parse(req.body);

    const [target] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!target) {
      throw new AppError(404, 'USER_NOT_FOUND', 'کاربر یافت نشد.');
    }

    await assignRoleToUser(userId, parsed.role, req.auth!.user.id);
    if (parsed.isActive !== undefined) {
      await db
        .update(users)
        .set({ isActive: parsed.isActive, updatedAt: new Date() })
        .where(eq(users.id, userId));
    }

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'admin.user_role_updated',
      targetType: 'user',
      targetId: userId,
      metadata: { role: parsed.role, isActive: parsed.isActive },
      req,
    });

    sendSuccess(res, { updated: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/roles', requirePermission('admin:users_manage'), async (_req, res, next) => {
  try {
    const roles = await listRolesWithPermissions();
    sendSuccess(res, { roles });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/orders', requirePermission('admin:orders_manage'), async (_req, res, next) => {
  try {
    const list = await db.select().from(orders).orderBy(desc(orders.createdAt)).limit(100);
    sendSuccess(res, { orders: list });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/transactions', requirePermission('admin:ledger_read'), async (_req, res, next) => {
  try {
    const list = await db
      .select()
      .from(paymentTransactions)
      .orderBy(desc(paymentTransactions.createdAt))
      .limit(100);
    sendSuccess(res, { transactions: list });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/refunds', requirePermission('admin:refunds_manage'), async (_req, res, next) => {
  try {
    const list = await db
      .select()
      .from(refundRequests)
      .orderBy(desc(refundRequests.createdAt))
      .limit(100);
    sendSuccess(res, { refunds: list });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/refunds/:id', requirePermission('admin:refunds_manage'), async (req: ApiRequest, res, next) => {
  try {
    const refundId = Number(req.params.id);
    if (!Number.isInteger(refundId) || refundId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه بازپرداخت نامعتبر است.');
    }
    const parsed = adminRefundActionSchema.parse(req.body);
    const updated = await adminApproveRefund(refundId, req.auth!.user.id, parsed, req);
    sendSuccess(res, { refund: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/disputes', requirePermission('admin:disputes_resolve'), async (_req, res, next) => {
  try {
    const list = await db.select().from(disputes).orderBy(desc(disputes.createdAt)).limit(100);
    sendSuccess(res, { disputes: list });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/disputes/:id', requirePermission('admin:disputes_resolve'), async (req: ApiRequest, res, next) => {
  try {
    const disputeId = Number(req.params.id);
    if (!Number.isInteger(disputeId) || disputeId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه اختلاف نامعتبر است.');
    }
    const parsed = disputeResolveSchema.parse(req.body);

    const [updated] = await db
      .update(disputes)
      .set({
        status: 'resolved',
        resolution: parsed.resolution,
        adminNote: parsed.adminNote,
        resolvedBy: req.auth!.user.id,
        resolvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(disputes.id, disputeId))
      .returning();

    if (!updated) {
      throw new AppError(404, 'DISPUTE_NOT_FOUND', 'اختلاف مورد نظر یافت نشد.');
    }

    await db
      .update(orderItems)
      .set({
        deliveryStatus: parsed.resolution === 'release_to_seller' ? 'buyer_confirmed' : 'cancelled',
      })
      .where(eq(orderItems.id, updated.orderItemId));

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'dispute.resolved',
      targetType: 'dispute',
      targetId: disputeId,
      metadata: { resolution: parsed.resolution },
      req,
    });

    sendSuccess(res, { dispute: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/audit-logs', requirePermission('admin:audit_read'), async (_req, res, next) => {
  try {
    const logs = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(150);
    sendSuccess(res, { logs });
  } catch (err) {
    next(err);
  }
});
