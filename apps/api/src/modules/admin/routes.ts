import { Router } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  auditLogs,
  db,
  disputes,
  orderItems,
  orders,
  paymentTransactions,
  payoutRequests,
  productAssets,
  products,
  productReviews,
  refundRequests,
  sellers,
  users,
} from '../../../../../packages/database/index.ts';
import {
  adminRefundActionSchema,
  adminUpdateUserRoleSchema,
  disputeResolveSchema,
  moderateProductReviewSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { getQueuesStatus } from '../jobs/queues.ts';
import { adminApproveRefund, expireStaleUnpaidOrders } from '../orders/service.ts';
import { assignRoleToUser, listRolesWithPermissions } from '../rbac/service.ts';
import { scanStoredAssetById } from '../storage/service.ts';

export const adminRouter = Router();

adminRouter.use(requireAuth);

adminRouter.get('/overview', requirePermission('admin:audit_read'), async (_req, res, next) => {
  try {
    const [
      [userCnt],
      [sellerCnt],
      [productCnt],
      [orderCnt],
      [pendingSellers],
      [pendingProducts],
      [pendingPayouts],
      [openDisputes],
      [duplicatePayments],
      [quarantinedAssets],
      [salesTotals],
    ] = await Promise.all([
      db.select({ c: sql<string>`count(*)` }).from(users).where(eq(users.isTestFixture, false)),
      db.select({ c: sql<string>`count(*)` }).from(sellers).where(eq(sellers.isTestFixture, false)),
      db.select({ c: sql<string>`count(*)` }).from(products),
      db.select({ c: sql<string>`count(*)` }).from(orders),
      db.select({ c: sql<string>`count(*)` }).from(sellers).where(and(eq(sellers.status, 'pending_review'), eq(sellers.isTestFixture, false))),
      db.select({ c: sql<string>`count(*)` }).from(products).where(eq(products.status, 'pending_review')),
      db.select({ c: sql<string>`count(*)` }).from(payoutRequests).where(eq(payoutRequests.status, 'pending')),
      db.select({ c: sql<string>`count(*)` }).from(disputes).where(eq(disputes.status, 'open')),
      db.select({ c: sql<string>`count(*)` }).from(paymentTransactions).where(eq(paymentTransactions.status, 'duplicate_paid')),
      db.select({ c: sql<string>`count(*)` }).from(productAssets).where(eq(productAssets.scanStatus, 'infected')),
      db
        .select({
          grossIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.lineTotalIrr} ELSE 0 END), 0)`,
          commissionIrr: sql<string>`COALESCE(SUM(CASE WHEN ${orders.paymentStatus} IN ('verified', 'refunded') THEN ${orderItems.commissionAmountIrr} ELSE 0 END), 0)`,
          refundedIrr: sql<string>`COALESCE(SUM(${orderItems.refundedAmountIrr}), 0)`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id)),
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
        duplicatePaymentsCount: Number(duplicatePayments?.c || 0),
        quarantinedAssetsCount: Number(quarantinedAssets?.c || 0),
        grossSalesIrr: Number(salesTotals?.grossIrr || 0),
        platformCommissionIrr: Number(salesTotals?.commissionIrr || 0),
        refundedIrr: Number(salesTotals?.refundedIrr || 0),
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
      .where(eq(users.isTestFixture, false))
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

    const { updated, createdRefundRequestId } = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(disputes)
        .where(eq(disputes.id, disputeId))
        .limit(1)
        .for('update');

      if (!current) {
        throw new AppError(404, 'DISPUTE_NOT_FOUND', 'اختلاف مورد نظر یافت نشد.');
      }
      if (current.status !== 'open') {
        throw new AppError(409, 'DISPUTE_ALREADY_RESOLVED', 'این اختلاف قبلاً بررسی و بسته شده است.');
      }

      const [resolved] = await tx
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

      const [item] = await tx
        .select({
          id: orderItems.id,
          lineTotalIrr: orderItems.lineTotalIrr,
          refundedAmountIrr: orderItems.refundedAmountIrr,
        })
        .from(orderItems)
        .where(eq(orderItems.id, resolved.orderItemId))
        .limit(1)
        .for('update');

      await tx
        .update(orderItems)
        .set({
          deliveryStatus: parsed.resolution === 'release_to_seller' ? 'buyer_confirmed' : 'cancelled',
        })
        .where(eq(orderItems.id, resolved.orderItemId));

      let refundId: number | null = null;
      if (parsed.resolution === 'refund_to_buyer' && item) {
        const remainingAmountIrr = Math.max(0, item.lineTotalIrr - item.refundedAmountIrr);
        if (remainingAmountIrr > 0) {
          const [existingRefund] = await tx
            .select({ id: refundRequests.id })
            .from(refundRequests)
            .where(
              and(
                eq(refundRequests.orderItemId, item.id),
                inArray(refundRequests.status, ['pending', 'approved']),
              ),
            )
            .limit(1);

          if (!existingRefund) {
            const [createdRefund] = await tx
              .insert(refundRequests)
              .values({
                orderId: resolved.orderId,
                orderItemId: item.id,
                refundType: 'partial_item',
                requestedBy: resolved.openedBy,
                reason: `ایجادشده بر اساس رأی مدیر در اختلاف #${resolved.id}: ${parsed.adminNote || resolved.reason}`,
                amountIrr: remainingAmountIrr,
                status: 'pending',
              })
              .returning({ id: refundRequests.id });
            refundId = createdRefund.id;
          }
        }
      }

      return { updated: resolved, createdRefundRequestId: refundId };
    });

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'dispute.resolved',
      targetType: 'dispute',
      targetId: disputeId,
      metadata: { resolution: parsed.resolution, createdRefundRequestId },
      req,
    });

    sendSuccess(res, {
      dispute: updated,
      ...(createdRefundRequestId ? { createdRefundRequestId } : {}),
    });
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

adminRouter.get('/jobs/status', requirePermission('admin:audit_read'), async (_req, res, next) => {
  try {
    const status = await getQueuesStatus();
    sendSuccess(res, status);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/jobs/expire-unpaid-orders', requirePermission('admin:orders_manage'), async (req: ApiRequest, res, next) => {
  try {
    const result = await expireStaleUnpaidOrders();
    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'admin.jobs.expire_unpaid_orders',
      targetType: 'order_batch',
      targetId: result.expiredOrderIds.length,
      metadata: result,
      req,
    });
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/reviews', requirePermission('admin:reviews_moderate'), async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' &&
      ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const reviews = await db.select({
      id: productReviews.id,
      productId: productReviews.productId,
      productTitle: products.title,
      orderItemId: productReviews.orderItemId,
      buyerId: productReviews.buyerId,
      buyerName: users.fullName,
      buyerEmail: users.email,
      rating: productReviews.rating,
      title: productReviews.title,
      body: productReviews.body,
      status: productReviews.status,
      moderationNote: productReviews.moderationNote,
      createdAt: productReviews.createdAt,
    }).from(productReviews)
      .innerJoin(products, eq(productReviews.productId, products.id))
      .innerJoin(users, eq(productReviews.buyerId, users.id))
      .where(eq(productReviews.status, status))
      .orderBy(desc(productReviews.createdAt)).limit(100);
    sendSuccess(res, { reviews });
  } catch (err) { next(err); }
});

adminRouter.patch('/reviews/:id', requirePermission('admin:reviews_moderate'), async (req: ApiRequest, res, next) => {
  try {
    const reviewId = Number(req.params.id);
    if (!Number.isInteger(reviewId) || reviewId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه نظر نامعتبر است.');
    }
    const parsed = moderateProductReviewSchema.parse(req.body);
    const [updated] = await db.update(productReviews).set({
      status: parsed.status,
      moderationNote: parsed.moderationNote ?? null,
      reviewedBy: req.auth!.user.id,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(productReviews.id, reviewId)).returning();
    if (!updated) throw new AppError(404, 'REVIEW_NOT_FOUND', 'نظر مورد نظر یافت نشد.');
    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'product_review.moderated',
      targetType: 'product_review',
      targetId: reviewId,
      metadata: { status: parsed.status, moderationNote: parsed.moderationNote },
      req,
    });
    sendSuccess(res, { review: updated });
  } catch (err) { next(err); }
});

adminRouter.get('/assets', requirePermission('admin:products_review'), async (_req, res, next) => {
  try {
    const assets = await db
      .select({
        id: productAssets.id,
        productId: productAssets.productId,
        originalFilename: productAssets.originalFilename,
        mimeType: productAssets.mimeType,
        sizeBytes: productAssets.sizeBytes,
        storageDriver: productAssets.storageDriver,
        scanStatus: productAssets.scanStatus,
        scanEngine: productAssets.scanEngine,
        scanSummary: productAssets.scanSummary,
        scannedAt: productAssets.scannedAt,
        quarantinedAt: productAssets.quarantinedAt,
        createdAt: productAssets.createdAt,
      })
      .from(productAssets)
      .orderBy(desc(productAssets.createdAt))
      .limit(100);
    sendSuccess(res, { assets });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/assets/:id/rescan', requirePermission('admin:products_review'), async (req: ApiRequest, res, next) => {
  try {
    const assetId = Number(req.params.id);
    if (!Number.isInteger(assetId) || assetId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه فایل نامعتبر است.');
    }
    const updated = await scanStoredAssetById(assetId);
    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'admin.asset.rescanned',
      targetType: 'product_asset',
      targetId: assetId,
      metadata: { scanStatus: updated.scanStatus, scanEngine: updated.scanEngine },
      req,
    });
    sendSuccess(res, { asset: updated });
  } catch (err) {
    next(err);
  }
});
