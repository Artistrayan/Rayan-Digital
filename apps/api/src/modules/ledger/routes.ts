import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { db, payoutRequests, sellers } from '../../../../../packages/database/index.ts';
import {
  adminPayoutActionSchema,
  payoutRequestSchema,
} from '../../../../../packages/validation/index.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import {
  adminReviewPayoutRequest,
  createSellerPayoutRequest,
  generateFinancialReconciliationReport,
  listAllLedgerEntries,
} from './service.ts';

export const ledgerRouter = Router();

ledgerRouter.get('/', requireAuth, requirePermission('admin:ledger_read'), async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const entries = await listAllLedgerEntries(limit);
    sendSuccess(res, { entries });
  } catch (err) {
    next(err);
  }
});

ledgerRouter.get('/reconciliation', requireAuth, requirePermission('admin:ledger_read'), async (_req, res, next) => {
  try {
    const report = await generateFinancialReconciliationReport();
    sendSuccess(res, report);
  } catch (err) {
    next(err);
  }
});

ledgerRouter.get('/export.csv', requireAuth, requirePermission('admin:ledger_read'), async (_req, res, next) => {
  try {
    const entries = await listAllLedgerEntries(500);
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? '');
      // Prevent CSV formula injection
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const header = [
      'entry_number',
      'account_scope',
      'seller_id',
      'entry_type',
      'direction',
      'amount_irr',
      'balance_after_irr',
      'order_id',
      'order_item_id',
      'payout_request_id',
      'description',
      'created_at',
    ].join(',');
    const lines = entries.map((e) =>
      [
        escapeCsv(e.entryNumber),
        escapeCsv(e.accountScope),
        escapeCsv(e.sellerId),
        escapeCsv(e.entryType),
        escapeCsv(e.direction),
        escapeCsv(e.amountIrr),
        escapeCsv(e.balanceAfterIrr),
        escapeCsv(e.orderId),
        escapeCsv(e.orderItemId),
        escapeCsv(e.payoutRequestId),
        escapeCsv(e.description),
        escapeCsv(e.createdAt instanceof Date ? e.createdAt.toISOString() : e.createdAt),
      ].join(','),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rayan-ledger-export.csv"');
    res.send(`\uFEFF${header}\n${lines.join('\n')}`);
  } catch (err) {
    next(err);
  }
});

ledgerRouter.get('/payouts/mine', requireAuth, requirePermission('seller:request_payout'), async (req: ApiRequest, res, next) => {
  try {
    const [seller] = await db
      .select({ id: sellers.id })
      .from(sellers)
      .where(eq(sellers.userId, req.auth!.user.id))
      .limit(1);

    if (!seller) {
      sendSuccess(res, { payouts: [] });
      return;
    }

    const list = await db
      .select()
      .from(payoutRequests)
      .where(eq(payoutRequests.sellerId, seller.id))
      .orderBy(desc(payoutRequests.createdAt));

    sendSuccess(res, { payouts: list });
  } catch (err) {
    next(err);
  }
});

ledgerRouter.post('/payouts', requireAuth, requirePermission('seller:request_payout'), async (req: ApiRequest, res, next) => {
  try {
    const parsed = payoutRequestSchema.parse(req.body);
    const payout = await createSellerPayoutRequest(req.auth!.user.id, parsed, req);
    sendSuccess(res, { payout }, 201);
  } catch (err) {
    next(err);
  }
});

ledgerRouter.get('/payouts/admin', requireAuth, requirePermission('admin:payouts_manage'), async (_req, res, next) => {
  try {
    const list = await db.select().from(payoutRequests).orderBy(desc(payoutRequests.createdAt));
    sendSuccess(res, { payouts: list });
  } catch (err) {
    next(err);
  }
});

ledgerRouter.patch('/payouts/:id', requireAuth, requirePermission('admin:payouts_manage'), async (req: ApiRequest, res, next) => {
  try {
    const payoutId = Number(req.params.id);
    if (!Number.isInteger(payoutId) || payoutId <= 0) {
      throw new AppError(400, 'INVALID_ID', 'شناسه درخواست تسویه نامعتبر است.');
    }
    const parsed = adminPayoutActionSchema.parse(req.body);
    const updated = await adminReviewPayoutRequest(payoutId, req.auth!.user.id, parsed, req);
    sendSuccess(res, { payout: updated });
  } catch (err) {
    next(err);
  }
});
