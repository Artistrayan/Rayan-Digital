import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { LedgerTx } from '../ledger/service.ts';
import { AppError } from '../../core/errors.ts';

export type FinancialCurrency = 'USD' | 'USDT';

type JournalLineInput = {
  accountCode: string;
  sellerId?: number | null;
  debitMinor: string;
  creditMinor: string;
  memo: string;
};

type SellerSaleInput = {
  sellerId: number;
  orderId: number;
  orderItemId: number;
  grossMinor: string;
  commissionMinor: string;
};

function positiveMinor(value: string, field: string): bigint {
  if (!/^[1-9][0-9]{0,37}$/.test(value)) {
    throw new AppError(400, 'INVALID_FINANCIAL_AMOUNT', `مبلغ ${field} باید عدد صحیح مثبت در واحد خرد ارز باشد.`);
  }
  return BigInt(value);
}

export function assertBalancedJournalLines(lines: JournalLineInput[]): void {
  if (lines.length < 2) {
    throw new AppError(400, 'INVALID_JOURNAL_LINES', 'سند حسابداری باید حداقل دو ردیف داشته باشد.');
  }
  let debits = 0n;
  let credits = 0n;
  for (const line of lines) {
    const debit = line.debitMinor === '0' ? 0n : positiveMinor(line.debitMinor, 'بدهکار');
    const credit = line.creditMinor === '0' ? 0n : positiveMinor(line.creditMinor, 'بستانکار');
    if ((debit > 0n) === (credit > 0n)) {
      throw new AppError(400, 'INVALID_JOURNAL_LINE', 'هر ردیف سند باید فقط یک طرف بدهکار یا بستانکار داشته باشد.');
    }
    if (line.accountCode === '2000' && (!line.sellerId || line.sellerId <= 0)) {
      throw new AppError(400, 'SELLER_SUBLEDGER_REQUIRED', 'ردیف حساب پرداختنی فروشنده باید شناسه فروشنده داشته باشد.');
    }
    if (line.accountCode !== '2000' && line.sellerId != null) {
      throw new AppError(400, 'UNEXPECTED_SELLER_SUBLEDGER', 'شناسه فروشنده فقط برای حساب پرداختنی فروشنده مجاز است.');
    }
    debits += debit;
    credits += credit;
  }
  if (debits <= 0n || debits !== credits) {
    throw new AppError(400, 'UNBALANCED_JOURNAL', 'جمع بدهکار و بستانکار سند باید دقیقاً برابر و بزرگ‌تر از صفر باشد.');
  }
}

async function postJournal(
  tx: LedgerTx,
  input: {
    currencyCode: FinancialCurrency;
    referenceType: string;
    referenceId: string;
    description: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
    lines: JournalLineInput[];
  },
): Promise<{ id: number; created: boolean }> {
  assertBalancedJournalLines(input.lines);
  const existing = await tx.execute(sql`
    SELECT id, currency_code, reference_type, reference_id, description
    FROM accounting_journals WHERE idempotency_key = ${input.idempotencyKey}
    LIMIT 1
  `);
  const prior = existing.rows[0] as Record<string, unknown> | undefined;
  if (prior) {
    if (
      prior.currency_code !== input.currencyCode ||
      prior.reference_type !== input.referenceType ||
      prior.reference_id !== input.referenceId ||
      prior.description !== input.description
    ) {
      throw new AppError(409, 'JOURNAL_IDEMPOTENCY_CONFLICT', 'کلید تکرار سند با عملیات مالی دیگری استفاده شده است.');
    }
    const priorLines = await tx.execute(sql`
      SELECT a.account_code, l.seller_id, l.debit_minor::text AS debit_minor,
             l.credit_minor::text AS credit_minor, COALESCE(l.memo, '') AS memo
      FROM accounting_journal_lines l
      JOIN accounting_accounts a ON a.id = l.account_id
      WHERE l.journal_id = ${Number(prior.id)}
      ORDER BY l.id
    `);
    const normalize = (rows: Array<Record<string, unknown>>) => rows.map((row) => ({
      accountCode: String(row.account_code),
      sellerId: row.seller_id == null ? null : Number(row.seller_id),
      debitMinor: String(row.debit_minor),
      creditMinor: String(row.credit_minor),
      memo: String(row.memo ?? ''),
    }));
    const expected = input.lines.map((line) => ({
      accountCode: line.accountCode,
      sellerId: line.sellerId ?? null,
      debitMinor: line.debitMinor,
      creditMinor: line.creditMinor,
      memo: line.memo,
    }));
    if (JSON.stringify(normalize(priorLines.rows as Array<Record<string, unknown>>)) !== JSON.stringify(expected)) {
      throw new AppError(409, 'JOURNAL_IDEMPOTENCY_CONFLICT', 'سند موجود با محتوای درخواست جدید یکسان نیست.');
    }
    return { id: Number(prior.id), created: false };
  }

  const journalNumber = `RDM-${input.currencyCode}-${crypto.randomUUID().toUpperCase()}`;
  const created = await tx.execute(sql`
    INSERT INTO accounting_journals
      (journal_number, currency_code, reference_type, reference_id, description,
       status, idempotency_key, metadata, posted_at)
    VALUES
      (${journalNumber}, ${input.currencyCode}, ${input.referenceType}, ${input.referenceId},
       ${input.description}, 'posted', ${input.idempotencyKey},
       ${JSON.stringify(input.metadata ?? {})}::jsonb, now())
    RETURNING id
  `);
  const journalId = Number((created.rows[0] as Record<string, unknown> | undefined)?.id);
  if (!Number.isSafeInteger(journalId) || journalId <= 0) {
    throw new AppError(500, 'JOURNAL_CREATE_FAILED', 'شماره سند حسابداری دریافت نشد.');
  }

  for (const line of input.lines) {
    const account = await tx.execute(sql`
      SELECT id FROM accounting_accounts
      WHERE account_code = ${line.accountCode}
        AND currency_code = ${input.currencyCode}
        AND is_active = true
      LIMIT 1
    `);
    const accountId = Number((account.rows[0] as Record<string, unknown> | undefined)?.id);
    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
      throw new AppError(500, 'ACCOUNT_NOT_CONFIGURED', `حساب ${line.accountCode} برای ${input.currencyCode} تعریف نشده است.`);
    }
    await tx.execute(sql`
      INSERT INTO accounting_journal_lines
        (journal_id, account_id, seller_id, debit_minor, credit_minor, memo)
      VALUES
        (${journalId}, ${accountId}, ${line.sellerId ?? null},
         ${line.debitMinor}::numeric, ${line.creditMinor}::numeric, ${line.memo})
    `);
  }
  return { id: journalId, created: true };
}

/**
 * Posts a payment/escrow-confirmed sale. Call only from the verified escrow
 * settlement transaction, never from order creation or a buyer-supplied receipt.
 * Account 1010 is a clearing control account; it is not a company operating wallet.
 */
export async function recordVerifiedSellerSale(
  tx: LedgerTx,
  input: {
    currencyCode: FinancialCurrency;
    orderId: number;
    orderNumber: string;
    paymentEvidenceRef: string;
    idempotencyKey: string;
    items: SellerSaleInput[];
  },
): Promise<number> {
  if (!input.items.length || !input.paymentEvidenceRef.trim()) {
    throw new AppError(400, 'SALE_EVIDENCE_REQUIRED', 'ثبت فروش به اقلام سفارش و مرجع تأیید پرداخت نیاز دارد.');
  }
  const bySeller = new Map<number, { gross: bigint; commission: bigint; items: SellerSaleInput[] }>();
  for (const item of input.items) {
    const gross = positiveMinor(item.grossMinor, 'فروش ناخالص');
    const commission = item.commissionMinor === '0' ? 0n : positiveMinor(item.commissionMinor, 'کمیسیون');
    if (commission > gross) {
      throw new AppError(400, 'INVALID_COMMISSION', 'کمیسیون نمی‌تواند از مبلغ فروش بیشتر باشد.');
    }
    const current = bySeller.get(item.sellerId) ?? { gross: 0n, commission: 0n, items: [] };
    current.gross += gross;
    current.commission += commission;
    current.items.push(item);
    bySeller.set(item.sellerId, current);
  }

  const lines: JournalLineInput[] = [];
  const grossTotal = [...bySeller.values()].reduce((sum, value) => sum + value.gross, 0n);
  const commissionTotal = [...bySeller.values()].reduce((sum, value) => sum + value.commission, 0n);
  lines.push({
    accountCode: '1010',
    debitMinor: grossTotal.toString(),
    creditMinor: '0',
    memo: `وجه تأییدشده در تسویه‌گر امانی سفارش ${input.orderNumber}`,
  });
  for (const [sellerId, values] of [...bySeller.entries()].sort(([a], [b]) => a - b)) {
    const net = values.gross - values.commission;
    if (net > 0n) {
      lines.push({
        accountCode: '2000',
        sellerId,
        debitMinor: '0',
        creditMinor: net.toString(),
        memo: `درآمد خالص فروشنده در سفارش ${input.orderNumber}`,
      });
    }
  }
  if (commissionTotal > 0n) {
    lines.push({
      accountCode: '4010',
      debitMinor: '0',
      creditMinor: commissionTotal.toString(),
      memo: `کمیسیون قطعی بازار از سفارش ${input.orderNumber}`,
    });
  }

  const posted = await postJournal(tx, {
    currencyCode: input.currencyCode,
    referenceType: 'verified_escrow_sale',
    referenceId: String(input.orderId),
    description: `ثبت فروش تأییدشده سفارش ${input.orderNumber}`,
    idempotencyKey: input.idempotencyKey,
    metadata: { paymentEvidenceRef: input.paymentEvidenceRef },
    lines,
  });
  if (!posted.created) return posted.id;
  const journalId = posted.id;

  for (const [sellerId, values] of [...bySeller.entries()].sort(([a], [b]) => a - b)) {
    const book = await tx.execute(sql`
      SELECT id FROM seller_financial_books
      WHERE seller_id = ${sellerId} AND currency_code = ${input.currencyCode}
      FOR UPDATE
    `);
    const bookId = Number((book.rows[0] as Record<string, unknown> | undefined)?.id);
    if (!Number.isSafeInteger(bookId) || bookId <= 0) {
      throw new AppError(409, 'SELLER_FINANCIAL_BOOK_MISSING', 'دفتر مالی فروشنده برای این ارز ایجاد نشده است.');
    }
    for (const item of values.items) {
      await tx.execute(sql`
        INSERT INTO seller_financial_ledger_entries
          (book_id, seller_id, currency_code, journal_id, entry_type, direction,
           amount_minor, pending_delta_minor, settled_delta_minor, order_id,
           order_item_id, idempotency_key, description, metadata)
        VALUES
          (${bookId}, ${sellerId}, ${input.currencyCode}, ${journalId}, 'gross_sale', 'in',
           ${item.grossMinor}::numeric, ${item.grossMinor}::numeric, 0, ${input.orderId},
           ${item.orderItemId}, ${input.idempotencyKey + ':gross:' + item.orderItemId},
           ${'فروش ناخالص سفارش ' + input.orderNumber}, ${JSON.stringify({ paymentEvidenceRef: input.paymentEvidenceRef })}::jsonb)
      `);
      if (item.commissionMinor !== '0') {
        await tx.execute(sql`
          INSERT INTO seller_financial_ledger_entries
            (book_id, seller_id, currency_code, journal_id, entry_type, direction,
             amount_minor, pending_delta_minor, settled_delta_minor, order_id,
             order_item_id, idempotency_key, description, metadata)
          VALUES
            (${bookId}, ${sellerId}, ${input.currencyCode}, ${journalId}, 'commission', 'out',
             ${item.commissionMinor}::numeric, -${item.commissionMinor}::numeric, 0, ${input.orderId},
             ${item.orderItemId}, ${input.idempotencyKey + ':commission:' + item.orderItemId},
             ${'کمیسیون بازار سفارش ' + input.orderNumber}, ${JSON.stringify({ paymentEvidenceRef: input.paymentEvidenceRef })}::jsonb)
        `);
      }
    }
  }
  return journalId;
}

/** Moves a seller's amount from pending to settled only after verified payout evidence. */
export async function recordVerifiedSellerPayout(
  tx: LedgerTx,
  input: {
    sellerId: number;
    currencyCode: FinancialCurrency;
    amountMinor: string;
    payoutEvidenceRef: string;
    idempotencyKey: string;
    description: string;
  },
): Promise<number> {
  const amount = positiveMinor(input.amountMinor, 'مبلغ تسویه');
  if (!input.payoutEvidenceRef.trim()) {
    throw new AppError(400, 'PAYOUT_EVIDENCE_REQUIRED', 'تسویه به مرجع پرداخت تأییدشده نیاز دارد.');
  }
  const book = await tx.execute(sql`
    SELECT id, pending_settlement_minor::text AS pending
    FROM seller_financial_books
    WHERE seller_id = ${input.sellerId} AND currency_code = ${input.currencyCode}
    FOR UPDATE
  `);
  const row = book.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new AppError(404, 'SELLER_FINANCIAL_BOOK_MISSING', 'دفتر مالی فروشنده یافت نشد.');

  const journalInput = {
    currencyCode: input.currencyCode,
    referenceType: 'verified_seller_payout',
    referenceId: input.idempotencyKey,
    description: input.description,
    idempotencyKey: input.idempotencyKey,
    metadata: { sellerId: input.sellerId, payoutEvidenceRef: input.payoutEvidenceRef },
    lines: [
      { accountCode: '2000', sellerId: input.sellerId, debitMinor: amount.toString(), creditMinor: '0', memo: input.description },
      { accountCode: '1010', debitMinor: '0', creditMinor: amount.toString(), memo: 'خروج وجه تسویه‌شده از حساب واسط' },
    ],
  };

  const priorJournal = await tx.execute(sql`
    SELECT id FROM accounting_journals WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1
  `);
  if (priorJournal.rows.length > 0) {
    const prior = await postJournal(tx, journalInput);
    return prior.id;
  }

  if (amount > BigInt(String(row.pending))) {
    throw new AppError(409, 'PAYOUT_EXCEEDS_PENDING', 'مبلغ تسویه از درآمد در انتظار تسویه بیشتر است.');
  }

  const posted = await postJournal(tx, journalInput);
  if (!posted.created) return posted.id;
  const journalId = posted.id;

  await tx.execute(sql`
    INSERT INTO seller_financial_ledger_entries
      (book_id, seller_id, currency_code, journal_id, entry_type, direction,
       amount_minor, pending_delta_minor, settled_delta_minor, idempotency_key,
       description, metadata)
    VALUES
      (${Number(row.id)}, ${input.sellerId}, ${input.currencyCode}, ${journalId}, 'settlement', 'out',
       ${amount.toString()}::numeric, -${amount.toString()}::numeric, ${amount.toString()}::numeric,
       ${input.idempotencyKey + ':seller-ledger'}, ${input.description},
       ${JSON.stringify({ payoutEvidenceRef: input.payoutEvidenceRef })}::jsonb)
  `);
  return journalId;
}
