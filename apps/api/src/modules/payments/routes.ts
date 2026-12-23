import crypto from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { appConfig } from '../../../../../packages/config/index.ts';
import {
  db,
  orders,
  paymentTransactions,
} from '../../../../../packages/database/index.ts';
import {
  initiatePaymentSchema,
  paymentCallbackSchema,
  adminDuplicatePaymentReviewSchema,
} from '../../../../../packages/validation/index.ts';
import { recordAuditLog } from '../../core/audit.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { finalizeVerifiedOrderPayment } from '../orders/service.ts';
import { getPaymentProviderAdapter } from './adapter.ts';

export const paymentsRouter = Router();

paymentsRouter.get(
  '/duplicate-payments',
  requireAuth,
  requirePermission('admin:payments_reconcile'),
  async (req, res, next) => {
    try {
      const requestedLimit = Number(req.query.limit ?? 50);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(100, Math.max(1, Math.trunc(requestedLimit)))
        : 50;

      const transactions = await db
        .select({
          id: paymentTransactions.id,
          orderId: paymentTransactions.orderId,
          orderNumber: orders.orderNumber,
          provider: paymentTransactions.provider,
          amountIrr: paymentTransactions.amountIrr,
          status: paymentTransactions.status,
          referenceId: paymentTransactions.referenceId,
          manualReviewStatus: paymentTransactions.manualReviewStatus,
          manualReviewNote: paymentTransactions.manualReviewNote,
          manualReviewedAt: paymentTransactions.manualReviewedAt,
          createdAt: paymentTransactions.createdAt,
          updatedAt: paymentTransactions.updatedAt,
          orderStatus: orders.status,
          orderPaymentStatus: orders.paymentStatus,
        })
        .from(paymentTransactions)
        .innerJoin(orders, eq(paymentTransactions.orderId, orders.id))
        .where(eq(paymentTransactions.status, 'duplicate_paid'))
        .orderBy(desc(paymentTransactions.updatedAt))
        .limit(limit);

      sendSuccess(res, { transactions });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.patch(
  '/duplicate-payments/:id/review',
  requireAuth,
  requirePermission('admin:payments_reconcile'),
  async (req: ApiRequest, res, next) => {
    try {
      const transactionId = Number(req.params.id);
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0) {
        throw new AppError(400, 'INVALID_ID', 'شناسه تراکنش نامعتبر است.');
      }
      const parsed = adminDuplicatePaymentReviewSchema.parse(req.body);
      const reviewedAt = new Date();

      const updated = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({
            id: paymentTransactions.id,
            status: paymentTransactions.status,
            manualReviewStatus: paymentTransactions.manualReviewStatus,
          })
          .from(paymentTransactions)
          .where(eq(paymentTransactions.id, transactionId))
          .limit(1)
          .for('update');

        if (!current) {
          throw new AppError(404, 'PAYMENT_TX_NOT_FOUND', 'تراکنش پرداخت یافت نشد.');
        }
        if (current.status !== 'duplicate_paid') {
          throw new AppError(409, 'PAYMENT_NOT_DUPLICATE', 'این تراکنش در صف بررسی پرداخت تکراری نیست.');
        }
        if (['resolved', 'closed_no_refund'].includes(current.manualReviewStatus)) {
          throw new AppError(409, 'PAYMENT_REVIEW_CLOSED', 'پرونده بررسی این پرداخت قبلاً بسته شده است.');
        }

        const [row] = await tx
          .update(paymentTransactions)
          .set({
            manualReviewStatus: parsed.status,
            manualReviewNote: parsed.reviewNote,
            manualReviewedBy: req.auth!.user.id,
            manualReviewedAt: reviewedAt,
            updatedAt: reviewedAt,
          })
          .where(eq(paymentTransactions.id, transactionId))
          .returning({
            id: paymentTransactions.id,
            manualReviewStatus: paymentTransactions.manualReviewStatus,
            manualReviewNote: paymentTransactions.manualReviewNote,
            manualReviewedAt: paymentTransactions.manualReviewedAt,
          });
        return row;
      });

      await recordAuditLog({
        actorUserId: req.auth!.user.id,
        action: 'payment.duplicate_manual_review_updated',
        targetType: 'payment_transaction',
        targetId: transactionId,
        metadata: { status: updated.manualReviewStatus },
        req,
      });

      sendSuccess(res, { review: updated });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.get(
  '/reconciliation/initiated',
  requireAuth,
  requirePermission('admin:payments_reconcile'),
  async (req, res, next) => {
    try {
      const requestedMinutes = Number(req.query.staleMinutes ?? 15);
      const staleMinutes = Number.isFinite(requestedMinutes)
        ? Math.min(7 * 24 * 60, Math.max(1, Math.trunc(requestedMinutes)))
        : 15;
      const requestedLimit = Number(req.query.limit ?? 50);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(100, Math.max(1, Math.trunc(requestedLimit)))
        : 50;
      const cutoff = new Date(Date.now() - staleMinutes * 60_000);

      const transactions = await db
        .select({
          id: paymentTransactions.id,
          orderId: paymentTransactions.orderId,
          orderNumber: orders.orderNumber,
          provider: paymentTransactions.provider,
          amountIrr: paymentTransactions.amountIrr,
          status: paymentTransactions.status,
          createdAt: paymentTransactions.createdAt,
          updatedAt: paymentTransactions.updatedAt,
          orderStatus: orders.status,
          orderPaymentStatus: orders.paymentStatus,
        })
        .from(paymentTransactions)
        .innerJoin(orders, eq(paymentTransactions.orderId, orders.id))
        .where(
          and(
            eq(paymentTransactions.status, 'initiated'),
            lt(paymentTransactions.createdAt, cutoff),
          ),
        )
        .orderBy(paymentTransactions.createdAt)
        .limit(limit);

      sendSuccess(res, { transactions, staleMinutes });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.post(
  '/reconciliation/:id/verify',
  requireAuth,
  requirePermission('admin:payments_reconcile'),
  async (req: ApiRequest, res, next) => {
    try {
      const transactionId = Number(req.params.id);
      if (!Number.isSafeInteger(transactionId) || transactionId <= 0) {
        throw new AppError(400, 'INVALID_ID', 'شناسه تراکنش نامعتبر است.');
      }

      const [row] = await db
        .select({
          transaction: paymentTransactions,
          order: orders,
        })
        .from(paymentTransactions)
        .innerJoin(orders, eq(paymentTransactions.orderId, orders.id))
        .where(eq(paymentTransactions.id, transactionId))
        .limit(1);

      if (!row) {
        throw new AppError(404, 'PAYMENT_TX_NOT_FOUND', 'تراکنش پرداخت یافت نشد.');
      }
      if (row.transaction.status === 'verified') {
        sendSuccess(res, {
          verified: true,
          alreadyVerified: true,
          transactionId,
          orderId: row.order.id,
        });
        return;
      }
      if (row.transaction.status === 'duplicate_paid') {
        sendSuccess(res, {
          verified: false,
          duplicatePayment: true,
          requiresManualReview: true,
          transactionId,
          orderId: row.order.id,
        });
        return;
      }
      if (row.transaction.status !== 'initiated') {
        throw new AppError(
          409,
          'PAYMENT_NOT_RECONCILABLE',
          'فقط تراکنش‌های در انتظار بررسی مجدد قابل تطبیق هستند.',
        );
      }

      const adapter = getPaymentProviderAdapter();
      if (!adapter.isConfigured()) {
        throw new AppError(503, 'PAYMENT_GATEWAY_NOT_CONFIGURED', 'درگاه پرداخت پیکربندی نشده است.');
      }
      if (adapter.providerName !== row.transaction.provider) {
        throw new AppError(
          409,
          'PAYMENT_PROVIDER_MISMATCH',
          'درگاه فعال با درگاه ثبت‌شده برای این تراکنش مطابقت ندارد.',
        );
      }

      // Never infer failure from a missing callback or an inconclusive provider
      // response. A false result leaves the transaction initiated for a later
      // reconciliation attempt; only a verified provider response can settle it.
      const verification = await adapter.verifyPayment({
        authority: row.transaction.authority,
        amountIrr: row.transaction.amountIrr,
        referenceId: row.transaction.referenceId,
      });

      if (!verification.verified) {
        await db
          .update(paymentTransactions)
          .set({
            rawGatewayResponse: verification.rawResponse,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(paymentTransactions.id, transactionId),
              eq(paymentTransactions.status, 'initiated'),
            ),
          );

        await recordAuditLog({
          actorUserId: req.auth!.user.id,
          action: 'payment.reconciliation_pending',
          targetType: 'payment_transaction',
          targetId: transactionId,
          metadata: { provider: row.transaction.provider, orderId: row.order.id },
          req,
        });

        sendSuccess(res, {
          verified: false,
          pendingVerification: true,
          transactionId,
          orderId: row.order.id,
        });
        return;
      }

      const settlement = await finalizeVerifiedOrderPayment(
        row.order.id,
        row.transaction.userId,
        row.transaction.id,
        {
          referenceId: verification.referenceId || null,
          rawResponse: verification.rawResponse,
        },
      );

      await recordAuditLog({
        actorUserId: req.auth!.user.id,
        action:
          settlement === 'duplicate_paid'
            ? 'payment.reconciliation_duplicate_paid'
            : 'payment.reconciled',
        targetType: 'payment_transaction',
        targetId: transactionId,
        metadata: {
          orderId: row.order.id,
          provider: row.transaction.provider,
          settlement,
          referenceId: verification.referenceId,
        },
        req,
      });

      sendSuccess(res, {
        verified: settlement !== 'duplicate_paid',
        duplicatePayment: settlement === 'duplicate_paid',
        requiresManualReview: settlement === 'duplicate_paid',
        alreadyVerified: settlement === 'already_verified',
        transactionId,
        orderId: row.order.id,
        referenceId: verification.referenceId,
      });
    } catch (err) {
      next(err);
    }
  },
);

paymentsRouter.get('/provider-status', (_req, res) => {
  const adapter = getPaymentProviderAdapter();
  sendSuccess(res, {
    provider: adapter.providerName,
    configured: adapter.isConfigured(),
    providerConfigured: adapter.isConfigured(),
    checkoutEnabled: adapter.providerName === 'payping' && adapter.isConfigured(),
    disabledReason: adapter.providerName === 'payping' && adapter.isConfigured()
      ? null
      : 'IRR_GATEWAY_NOT_CONFIGURED',
  });
});

paymentsRouter.post('/initiate', requireAuth, async (req: ApiRequest, res, next) => {
  try {
    const parsed = initiatePaymentSchema.parse(req.body);
    const adapter = getPaymentProviderAdapter();
    const callbackUrl = `${appConfig.payment.callbackBaseUrl.replace(/\/+$/, '')}/api/v1/payments/callback`;

    // Reserve a short-lived initiation slot under the order row lock, commit
    // immediately, and call the external gateway HTTP API outside any DB lock
    // so slow gateways never pin database connections or row locks.
    const reservation = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${parsed.idempotencyKey}, 0))`,
      );

      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, parsed.orderId), eq(orders.buyerId, req.auth!.user.id)))
        .limit(1)
        .for('update');

      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'سفارش یافت نشد.');
      }
      if (order.currencyCode === 'IRR') {
        if (adapter.providerName !== 'payping' || !adapter.isConfigured()) {
          throw new AppError(503, 'PAYPING_NOT_CONFIGURED', 'برای سفارش ریالی باید درگاه پی‌پینگ با توکن معتبر پیکربندی شود.');
        }
      } else if (order.currencyCode === 'USD') {
        throw new AppError(
          503,
          'USDT_ESCROW_CHECKOUT_NOT_ENABLED',
          'سفارش دلاری فقط پس از اتصال قرارداد امانی و تأیید پرداخت USDT روی TRON قابل پرداخت خواهد بود.',
        );
      } else {
        throw new AppError(400, 'PAYMENT_CURRENCY_UNSUPPORTED', 'ارز سفارش پشتیبانی نمی‌شود.');
      }
      if (order.paymentStatus === 'verified') {
        throw new AppError(409, 'ORDER_ALREADY_PAID', 'این سفارش قبلاً پرداخت شده است.');
      }
      if (order.status === 'cancelled') {
        throw new AppError(400, 'ORDER_CANCELLED', 'سفارش لغو شده قابل پرداخت نیست.');
      }

      const [existing] = await tx
        .select()
        .from(paymentTransactions)
        .where(eq(paymentTransactions.idempotencyKey, parsed.idempotencyKey))
        .limit(1);

      if (existing) {
        if (existing.userId !== req.auth!.user.id || existing.orderId !== order.id) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'این کلید پرداخت قبلاً برای سفارش یا حساب دیگری استفاده شده است.',
          );
        }
        return { mode: 'existing' as const, transaction: existing };
      }

      const [pendingTransaction] = await tx
        .select({ id: paymentTransactions.id })
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.orderId, order.id),
            inArray(paymentTransactions.status, ['initiated', 'creating_session']),
          ),
        )
        .limit(1);

      if (pendingTransaction) {
        throw new AppError(
          409,
          'PAYMENT_ALREADY_INITIATED',
          'برای این سفارش یک نشست پرداخت فعال وجود دارد؛ ابتدا همان پرداخت را تکمیل کنید.',
        );
      }

      const [placeholder] = await tx
        .insert(paymentTransactions)
        .values({
          orderId: order.id,
          userId: req.auth!.user.id,
          provider: adapter.providerName,
          authority: `pending:${crypto.randomUUID()}`,
          amountIrr: order.totalIrr,
          status: 'creating_session',
          idempotencyKey: parsed.idempotencyKey,
        })
        .returning();

      return { mode: 'reserved' as const, order, placeholder };
    });

    if (reservation.mode === 'existing') {
      sendSuccess(res, { transaction: reservation.transaction });
      return;
    }

    let gatewayResult;
    try {
      gatewayResult = await adapter.initiatePayment({
        orderId: reservation.order.id,
        orderNumber: reservation.order.orderNumber,
        amountIrr: reservation.order.totalIrr,
        callbackUrl,
        description: `پرداخت سفارش ${reservation.order.orderNumber} در Rayan Digital Market`,
        buyerEmail: req.auth!.user.email,
        buyerName: req.auth!.user.fullName,
        buyerPhone: req.auth!.user.phone,
      });
    } catch (gatewayError) {
      await db
        .update(paymentTransactions)
        .set({
          status: 'initiate_failed',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(paymentTransactions.id, reservation.placeholder.id),
            eq(paymentTransactions.status, 'creating_session'),
          ),
        )
        .catch(() => {});
      throw gatewayError;
    }

    const transaction = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(paymentTransactions)
        .set({
          provider: gatewayResult.provider,
          authority: gatewayResult.authority,
          status: 'initiated',
          rawGatewayResponse: gatewayResult.rawResponse,
          updatedAt: new Date(),
        })
        .where(eq(paymentTransactions.id, reservation.placeholder.id))
        .returning();

      await tx
        .update(orders)
        .set({ paymentStatus: 'pending_gateway', updatedAt: new Date() })
        .where(
          and(
            eq(orders.id, reservation.order.id),
            ne(orders.paymentStatus, 'verified'),
          ),
        );

      return updated;
    });

    const result = {
      transaction,
      redirectUrl: gatewayResult.redirectUrl,
      created: true,
    };

    if (result.created) {
      await recordAuditLog({
        actorUserId: req.auth!.user.id,
        action: 'payment.initiated',
        targetType: 'payment_transaction',
        targetId: result.transaction.id,
        metadata: { provider: result.transaction.provider, authority: result.transaction.authority },
        req,
      });
    }

    sendSuccess(res, {
      transaction: result.transaction,
      ...(result.redirectUrl ? { redirectUrl: result.redirectUrl } : {}),
    });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.post('/callback', async (req, res, next) => {
  try {
    const callbackAdapter = getPaymentProviderAdapter();
    let callbackBody: Record<string, unknown> = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown> : {};
    if (callbackAdapter.providerName === 'payping') {
      let data: Record<string, unknown> = {};
      try {
        const rawData = callbackBody.data;
        data = typeof rawData === 'string'
          ? JSON.parse(rawData) as Record<string, unknown>
          : rawData && typeof rawData === 'object' ? rawData as Record<string, unknown> : {};
      } catch {
        throw new AppError(400, 'PAYPING_CALLBACK_INVALID', 'داده بازگشت پی‌پینگ قابل پردازش نیست.');
      }
      callbackBody = {
        authority: String(data.paymentCode ?? ''),
        referenceId: String(data.paymentRefId ?? ''),
        status: Number(callbackBody.status) === 1 ? 'OK' : 'FAILED',
        amountToman: data.amount,
        clientRefId: data.clientRefId,
      };
    }
    const parsed = paymentCallbackSchema.parse(callbackBody);
    const [txRecord] = await db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.authority, parsed.authority))
      .limit(1);

    if (!txRecord) {
      throw new AppError(404, 'PAYMENT_TX_NOT_FOUND', 'تراکنش پرداخت یافت نشد.');
    }
    if (txRecord.provider === 'payping') {
      const [order] = await db.select().from(orders).where(eq(orders.id, txRecord.orderId)).limit(1);
      const amountToman = Number(callbackBody.amountToman);
      if (!order || order.currencyCode !== 'IRR' || String(callbackBody.clientRefId ?? '') !== order.orderNumber) {
        throw new AppError(409, 'PAYPING_ORDER_REFERENCE_MISMATCH', 'شناسه سفارش بازگشتی از پی‌پینگ با سفارش ثبت‌شده مطابقت ندارد.');
      }
      if (!Number.isSafeInteger(amountToman) || amountToman <= 0 || amountToman * 10 !== txRecord.amountIrr) {
        throw new AppError(409, 'PAYPING_AMOUNT_MISMATCH', 'مبلغ اعلام‌شده از پی‌پینگ با مبلغ ریالی سفارش مطابقت ندارد.');
      }
      await db.update(paymentTransactions)
        .set({ referenceId: parsed.referenceId || null, updatedAt: new Date() })
        .where(eq(paymentTransactions.id, txRecord.id));
    }

    if (txRecord.status === 'verified') {
      sendSuccess(res, { verified: true, alreadyVerified: true, orderId: txRecord.orderId });
      return;
    }

    if (parsed.status.toUpperCase() !== 'OK') {
      // Do not trust an unauthenticated callback status to mark an active
      // payment or order as failed. Keep the transaction reconcilable until
      // confirmed directly with the gateway or expired by policy.
      await recordAuditLog({
        actorUserId: null,
        action: 'payment.callback_non_ok_ignored',
        targetType: 'payment_transaction',
        targetId: txRecord.id,
        metadata: { orderId: txRecord.orderId, reportedStatus: parsed.status },
        req,
      });

      sendSuccess(res, {
        verified: false,
        pendingVerification: true,
        orderId: txRecord.orderId,
      });
      return;
    }

    const verifyRes = await getPaymentProviderAdapter().verifyPayment({
      authority: txRecord.authority,
      amountIrr: txRecord.amountIrr,
      referenceId: parsed.referenceId || null,
    });

    if (!verifyRes.verified) {
      // A negative or inconclusive verification response is not enough to
      // prove non-payment. Keep the transaction reconcilable and never turn a
      // missing/late gateway confirmation into a false failed payment.
      await db
        .update(paymentTransactions)
        .set({
          rawGatewayResponse: verifyRes.rawResponse,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(paymentTransactions.id, txRecord.id),
            eq(paymentTransactions.status, 'initiated'),
          ),
        );

      await recordAuditLog({
        actorUserId: txRecord.userId,
        action: 'payment.verification_pending',
        targetType: 'payment_transaction',
        targetId: txRecord.id,
        metadata: { orderId: txRecord.orderId, provider: txRecord.provider },
        req,
      });

      sendSuccess(res, {
        verified: false,
        pendingVerification: true,
        orderId: txRecord.orderId,
      });
      return;
    }

    // The finalizer commits payment status, order state, ledger entries, and
    // delivery together. A retry after a process crash can safely re-verify.
    const settlement = await finalizeVerifiedOrderPayment(
      txRecord.orderId,
      txRecord.userId,
      txRecord.id,
      {
        referenceId: verifyRes.referenceId || parsed.referenceId || null,
        rawResponse: verifyRes.rawResponse,
      },
    );

    await recordAuditLog({
      actorUserId: txRecord.userId,
      action: settlement === 'duplicate_paid' ? 'payment.duplicate_paid' : 'payment.verified',
      targetType: 'payment_transaction',
      targetId: txRecord.id,
      metadata: {
        orderId: txRecord.orderId,
        referenceId: verifyRes.referenceId,
        authority: txRecord.authority,
        settlement,
      },
      req,
    });

    if (settlement === 'duplicate_paid') {
      sendSuccess(res, {
        verified: false,
        duplicatePayment: true,
        requiresManualReview: true,
        orderId: txRecord.orderId,
        referenceId: verifyRes.referenceId,
      });
      return;
    }

    sendSuccess(res, {
      verified: true,
      alreadyVerified: settlement === 'already_verified',
      orderId: txRecord.orderId,
      referenceId: verifyRes.referenceId,
    });
  } catch (err) {
    next(err);
  }
});
