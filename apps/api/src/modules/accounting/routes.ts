import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../../../../../packages/database/index.ts';
import { sendSuccess } from '../../core/errors.ts';
import { requireAuth, requirePermission } from '../auth/middleware.ts';

export const accountingRouter = Router();
const adminRead = [requireAuth, requirePermission('admin:ledger_read')] as const;

accountingRouter.get('/accounts', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT a.id, a.account_code AS "accountCode", a.account_name AS "accountName",
             a.account_type AS "accountType", a.normal_balance AS "normalBalance",
             a.currency_code AS "currencyCode", a.is_active AS "isActive",
             COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted'), 0)::text AS "totalDebitsMinor",
             COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted'), 0)::text AS "totalCreditsMinor",
             (COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted'), 0))::text AS "netDebitMinor"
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

accountingRouter.get('/trial-balance', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      WITH posted_totals AS (
        SELECT a.id, a.account_code, a.account_name, a.account_type, a.currency_code,
               COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted'), 0) AS net_minor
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
               COALESCE(SUM(l.debit_minor) FILTER (WHERE j.status = 'posted'), 0) - COALESCE(SUM(l.credit_minor) FILTER (WHERE j.status = 'posted'), 0) AS net_minor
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
             COALESCE(jsonb_agg(jsonb_build_object(
               'accountCode', a.account_code,
               'accountName', a.account_name,
               'debitMinor', l.debit_minor::text,
               'creditMinor', l.credit_minor::text,
               'memo', l.memo
             ) ORDER BY l.id) FILTER (WHERE l.id IS NOT NULL), '[]'::jsonb) AS lines
      FROM accounting_journals j
      LEFT JOIN accounting_journal_lines l ON l.journal_id = j.id
      LEFT JOIN accounting_accounts a ON a.id = l.account_id
      GROUP BY j.id
      ORDER BY j.effective_at DESC, j.id DESC
      LIMIT ${limit}
    `);
    sendSuccess(res, { journals: result.rows });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/fx-rates', ...adminRead, async (_req, res, next) => {
  try {
    const result = await db.execute(sql`
      SELECT id, base_currency_code AS "baseCurrencyCode",
             quote_currency_code AS "quoteCurrencyCode",
             rate::text, source, observed_at AS "observedAt", created_at AS "createdAt"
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
