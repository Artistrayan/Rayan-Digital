import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../../../../packages/database/index.ts';
import { AppError, sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission, type ApiRequest } from '../auth/middleware.ts';
import { reverseAccountingJournal } from './service.ts';
import { recordAuditLog } from '../../core/audit.ts';

export const accountingRouter = Router();
const adminRead = [requireAuth, requirePermission('admin:ledger_read')] as const;

accountingRouter.post('/journals/:id/reverse', requireAuth, requirePermission('admin:ledger_post'), async (req: ApiRequest, res, next) => {
  try {
    const journalId = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
    if (!Number.isSafeInteger(journalId) || journalId <= 0) {
      throw new AppError(400, 'INVALID_JOURNAL_ID', 'شناسه سند حسابداری معتبر نیست.');
    }
    if (reason.length < 5 || reason.length > 500) {
      throw new AppError(400, 'INVALID_REVERSAL_REASON', 'علت معکوس‌سازی باید بین ۵ تا ۵۰۰ نویسه باشد.');
    }
    if (!/^[A-Za-z0-9:_-]{8,160}$/.test(idempotencyKey)) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'کلید یکتای عملیات معتبر نیست.');
    }

    const reversalJournalId = await db.transaction((tx) =>
      reverseAccountingJournal(tx, { journalId, idempotencyKey, reason }),
    );

    await recordAuditLog({
      actorUserId: req.auth!.user.id,
      action: 'accounting.journal_reversed',
      targetType: 'accounting_journal',
      targetId: reversalJournalId,
      metadata: { sourceJournalId: journalId, reason, idempotencyKey },
      req,
    });

    sendSuccess(res, { reversalJournalId }, 201);
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/accounts', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT a.id, a.account_code AS "accountCode", a.account_name AS "accountName",
             a.account_type AS "accountType", a.normal_balance AS "normalBalance",
             a.currency_code AS "currencyCode", a.is_active AS "isActive",
             COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "totalDebitsMinor",
             COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "totalCreditsMinor",
             (COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0))::text AS "netDebitMinor"
      FROM accounting_accounts a
      LEFT JOIN accounting_journal_lines l ON l.account_id = a.id
      LEFT JOIN accounting_journals j ON j.id = l.journal_id AND j.status = 'posted'
      WHERE a.is_active = true
      GROUP BY a.id
      ORDER BY a.currency_code, a.account_code
    `);
    sendSuccess(res, { accounts: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/seller-books', ...adminRead, async (req, res, next) => {
  try {
    const sellerId = req.query.sellerId ? Number(req.query.sellerId) : null;
    if (sellerId !== null && (!Number.isInteger(sellerId) || sellerId <= 0)) {
      throw new AppError(400, 'INVALID_SELLER_ID', 'شناسه فروشنده معتبر نیست.');
    }
    const result = await db.execute(sql`
      SELECT book_id AS "bookId", seller_id AS "sellerId", shop_name AS "shopName",
             currency_code AS "currencyCode",
             total_in_minor::text AS "totalInMinor",
             total_out_minor::text AS "totalOutMinor",
             book_balance_minor::text AS "bookBalanceMinor",
             pending_settlement_minor::text AS "pendingSettlementMinor",
             settled_income_minor::text AS "settledIncomeMinor",
             updated_at AS "updatedAt"
      FROM seller_financial_book_report
      WHERE (${sellerId}::integer IS NULL OR seller_id = ${sellerId})
        AND NOT EXISTS (SELECT 1 FROM sellers s WHERE s.id = seller_financial_book_report.seller_id AND s.is_test_fixture = true)
      ORDER BY seller_id, currency_code
    `);
    sendSuccess(res, { books: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/company-summary', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT a.currency_code AS "currencyCode",
             COALESCE(SUM(CASE WHEN a.account_code IN ('4000', '4010')
                      THEN l.credit_minor - l.debit_minor ELSE 0 END) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "companyRevenueMinor",
             COALESCE(SUM(CASE WHEN a.account_code = '2000'
                      THEN l.credit_minor - l.debit_minor ELSE 0 END) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "sellerNetPayableMinor",
             COALESCE(SUM(CASE WHEN a.account_code = '1110'
                      THEN l.debit_minor - l.credit_minor ELSE 0 END) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "sellerReceivableMinor",
             COALESCE(SUM(CASE WHEN a.account_code = '2020'
                      THEN l.credit_minor - l.debit_minor ELSE 0 END) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0)::text AS "customerFundsHeldMinor"
      FROM accounting_accounts a
      LEFT JOIN accounting_journal_lines l ON l.account_id = a.id
      LEFT JOIN accounting_journals j ON j.id = l.journal_id AND j.status = 'posted'
      WHERE a.account_code IN ('1110', '2000', '2020', '4000', '4010')
        AND a.currency_code IN ('IRR', 'USD', 'USDT')
      GROUP BY a.currency_code
      ORDER BY a.currency_code
    `);
    sendSuccess(res, { summary: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/seller-books/:sellerId/entries', ...adminRead, async (req, res, next) => {
  try {
    const sellerId = Number(req.params.sellerId);
    if (!Number.isSafeInteger(sellerId) || sellerId <= 0) {
      throw new AppError(400, 'INVALID_SELLER_ID', 'شناسه فروشنده معتبر نیست.');
    }
    const currencyCode = String(req.query.currencyCode ?? '');
    if (currencyCode !== 'IRR' && currencyCode !== 'USD' && currencyCode !== 'USDT') {
      throw new AppError(400, 'INVALID_CURRENCY', 'ارز دفتر باید IRR، USD یا USDT باشد.');
    }
    const result = await db.execute(sql`
      SELECT e.id, e.entry_type AS "entryType", e.direction,
             e.amount_minor::text AS "amountMinor",
             e.pending_delta_minor::text AS "pendingDeltaMinor",
             e.settled_delta_minor::text AS "settledDeltaMinor",
             e.journal_id AS "journalId", j.journal_number AS "journalNumber",
             e.order_id AS "orderId", e.order_item_id AS "orderItemId",
             e.reversal_of AS "reversalOf", e.idempotency_key AS "idempotencyKey",
             e.description, e.metadata, e.created_at AS "createdAt"
      FROM seller_financial_ledger_entries e
      JOIN accounting_journals j ON j.id = e.journal_id
      JOIN sellers s ON s.id = e.seller_id AND s.is_test_fixture = false
      WHERE e.seller_id = ${sellerId} AND e.currency_code = ${currencyCode}
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT 500
    `);
    sendSuccess(res, { entries: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/trial-balance', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      WITH posted_totals AS (
        SELECT a.id, a.account_code, a.account_name, a.account_type, a.currency_code,
               COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0) AS net_minor
        FROM accounting_accounts a
        LEFT JOIN accounting_journal_lines l ON l.account_id = a.id
        LEFT JOIN accounting_journals j ON j.id = l.journal_id AND j.status = 'posted'
        WHERE a.is_active = true
        GROUP BY a.id
      )
      SELECT currency_code AS "currencyCode",
             account_code AS "accountCode",
             account_name AS "accountName",
             account_type AS "accountType",
             GREATEST(net_minor, 0)::text AS "debitBalanceMinor",
             GREATEST(-net_minor, 0)::text AS "creditBalanceMinor"
      FROM posted_totals
      ORDER BY currency_code, account_code
    `);
    const totals = await db.execute(sql`
      WITH posted_totals AS (
        SELECT a.currency_code,
               COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted' AND j.idempotency_key NOT LIKE 'test-%' AND j.idempotency_key NOT LIKE 'reverse-test-%' AND COALESCE(j.reference_type, '') NOT LIKE 'test%' AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true' AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'), 0) AS net_minor
        FROM accounting_accounts a
        LEFT JOIN accounting_journal_lines l ON l.account_id = a.id
        LEFT JOIN accounting_journals j ON j.id = l.journal_id AND j.status = 'posted'
        WHERE a.is_active = true
        GROUP BY a.id
      )
      SELECT currency_code AS "currencyCode",
             SUM(GREATEST(net_minor, 0))::text AS "debitTotalMinor",
             SUM(GREATEST(-net_minor, 0))::text AS "creditTotalMinor",
             (SUM(GREATEST(net_minor, 0)) = SUM(GREATEST(-net_minor, 0))) AS balanced
      FROM posted_totals
      GROUP BY currency_code
      ORDER BY currency_code
    `);
    sendSuccess(res, { lines: result.rows, totals: totals.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/journals', ...adminRead, async (req, res, next) => {
  try {
    const requestedLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(250, Math.max(1, Math.trunc(requestedLimit)))
      : 100;
    const result = await db.execute(sql`
      SELECT j.id, j.journal_number AS "journalNumber",
             j.currency_code AS "currencyCode", j.reference_type AS "referenceType",
             j.reference_id AS "referenceId", j.description, j.status,
             j.effective_at AS "effectiveAt", j.posted_at AS "postedAt",
             j.created_at AS "createdAt",
             j.reversal_of AS "reversalOf",
             (SELECT r.id FROM accounting_journals r WHERE r.reversal_of = j.id LIMIT 1) AS "reversedByJournalId",
             COALESCE(jsonb_agg(jsonb_build_object(
               'accountCode', a.account_code,
               'accountName', a.account_name,
               'sellerId', l.seller_id,
               'debitMinor', l.debit_minor::text,
               'creditMinor', l.credit_minor::text,
               'memo', l.memo
             ) ORDER BY l.id) FILTER (WHERE l.id IS NOT NULL), '[]'::jsonb) AS lines
      FROM accounting_journals j
      LEFT JOIN accounting_journal_lines l ON l.journal_id = j.id
      LEFT JOIN accounting_accounts a ON a.id = l.account_id
      WHERE j.idempotency_key NOT LIKE 'test-%'
        AND j.idempotency_key NOT LIKE 'reverse-test-%'
        AND COALESCE(j.reference_type, '') NOT LIKE 'test%'
        AND COALESCE(j.metadata->>'test_fixture', 'false') <> 'true'
        AND COALESCE(j.metadata->>'test_fixture_reversal', 'false') <> 'true'
      GROUP BY j.id
      ORDER BY j.effective_at DESC, j.id DESC
      LIMIT ${limit}
    `);
    sendSuccess(res, { journals: result.rows });
  } catch (err) {
    next(err);
  }
});


accountingRouter.post('/fx-rates', requireAuth, requirePermission('admin:fx_rates_manage'), async (req: ApiRequest, res, next) => {
  try {
    const rate = typeof req.body?.rate === 'string' ? req.body.rate.trim() : '';
    const source = typeof req.body?.source === 'string' ? req.body.source.trim() : '';
    const observedAtRaw = typeof req.body?.observedAt === 'string' ? req.body.observedAt.trim() : '';
    const validUntilRaw = typeof req.body?.validUntil === 'string' ? req.body.validUntil.trim() : '';
    // Rate convention: 1 USD = rate USDT. Keep decimal input as text; never
    // parse through JS floating point or accept an already-expired quote.
    if (!/^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/.test(rate) || /^0(?:\.0+)?$/.test(rate)) {
      throw new AppError(400, 'INVALID_FX_RATE', 'نرخ باید یک عدد اعشاری مثبت و معتبر باشد.');
    }
    if (source.length < 3 || source.length > 160) {
      throw new AppError(400, 'INVALID_FX_SOURCE', 'منبع نرخ باید بین ۳ تا ۱۶۰ نویسه باشد.');
    }
    const observedAt = new Date(observedAtRaw);
    const validUntil = new Date(validUntilRaw);
    const now = Date.now();
    if (
      !observedAtRaw ||
      !validUntilRaw ||
      Number.isNaN(observedAt.getTime()) ||
      Number.isNaN(validUntil.getTime()) ||
      observedAt.getTime() > now + 5 * 60_000 ||
      observedAt.getTime() < now - 10 * 60_000 ||
      validUntil.getTime() <= now ||
      validUntil.getTime() <= observedAt.getTime() ||
      validUntil.getTime() > observedAt.getTime() + 60 * 60_000
    ) {
      throw new AppError(400, 'INVALID_FX_VALIDITY', 'زمان نرخ باید تازه باشد و اعتبار آن بین زمان مشاهده تا حداکثر یک ساعت آینده قرار گیرد.');
    }

    const created = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        INSERT INTO accounting_fx_rates
          (base_currency_code, quote_currency_code, rate, source, observed_at, valid_until)
        VALUES ('USD', 'USDT', ${rate}::numeric, ${source}, ${observedAt.toISOString()}::timestamptz, ${validUntil.toISOString()}::timestamptz)
        RETURNING id, base_currency_code AS "baseCurrencyCode",
                  quote_currency_code AS "quoteCurrencyCode", rate::text,
                  source, observed_at AS "observedAt", valid_until AS "validUntil",
                  created_at AS "createdAt"
      `);
      const row = result.rows[0] as Record<string, unknown> | undefined;
      if (!row) throw new AppError(500, 'FX_RATE_CREATE_FAILED', 'ثبت نرخ تبدیل انجام نشد.');
      await tx.execute(sql`
        INSERT INTO audit_logs
          (actor_user_id, action, target_type, target_id, metadata, ip_address, user_agent)
        VALUES (
          ${req.auth!.user.id}, 'accounting.usd_usdt_fx_quote_created', 'fx_rate',
          ${String(row['id'])},
          ${JSON.stringify({ baseCurrencyCode: 'USD', quoteCurrencyCode: 'USDT', rate, source, observedAt: observedAt.toISOString(), validUntil: validUntil.toISOString() })}::jsonb,
          ${req.ip || req.socket.remoteAddress || null},
          ${req.headers['user-agent'] || null}
        )
      `);
      return row;
    });
    sendSuccess(res, { rate: created }, 201);
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/fx-rates', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT id, base_currency_code AS "baseCurrencyCode",
             quote_currency_code AS "quoteCurrencyCode",
             rate::text, source, observed_at AS "observedAt", valid_until AS "validUntil", created_at AS "createdAt"
      FROM accounting_fx_rates
      ORDER BY observed_at DESC, id DESC
      LIMIT 250
    `);
    sendSuccess(res, { rates: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/settings', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT setting_key AS key, setting_value AS value, updated_at AS "updatedAt"
      FROM accounting_settings
      ORDER BY setting_key
    `);
    sendSuccess(res, { settings: result.rows });
  } catch (err) {
    next(err);
  }
});
