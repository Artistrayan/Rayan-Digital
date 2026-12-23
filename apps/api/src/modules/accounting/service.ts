import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { LedgerTx } from '../ledger/service.ts';
import { AppError } from '../../core/errors.ts';

export type FinancialCurrency = 'IRR' | 'USD' | 'USDT';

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

export function stableMetadataJson(value: unknown): string {
  const parsed = typeof value === 'string' ? JSON.parse(value) as Record<string, unknown> : (value ?? {}) as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(Object.entries(parsed).sort(([a], [b]) => a.localeCompare(b))));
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
    SELECT id, currency_code, reference_type, reference_id, description, metadata
    FROM accounting_journals WHERE idempotency_key = ${input.idempotencyKey}
    LIMIT 1
  `);
  const prior = existing.rows[0] as Record<string, unknown> | undefined;
  if (prior) {
    if (
      prior.currency_code !== input.currencyCode ||
      prior.reference_type !== input.referenceType ||
      prior.reference_id !== input.referenceId ||
      prior.description !== input.description ||
      stableMetadataJson(prior.metadata) !== stableMetadataJson(input.metadata ?? {})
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

  const journalNumber = `RDM-${input.currencyCode}-${randomUUID().toUpperCase()}`;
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
    orderId: number;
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
    SELECT id
    FROM seller_financial_books
    WHERE seller_id = ${input.sellerId} AND currency_code = ${input.currencyCode}
    FOR UPDATE
  `);
  const row = book.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new AppError(404, 'SELLER_FINANCIAL_BOOK_MISSING', 'دفتر مالی فروشنده یافت نشد.');

  const journalInput = {
    currencyCode: input.currencyCode,
    referenceType: 'verified_seller_payout',
    referenceId: `${input.sellerId}:${input.orderId}`,
    description: input.description,
    idempotencyKey: input.idempotencyKey,
    metadata: { sellerId: input.sellerId, orderId: input.orderId, payoutEvidenceRef: input.payoutEvidenceRef },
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

  const orderPendingResult = await tx.execute(sql`
    SELECT COALESCE(SUM(pending_delta_minor), 0)::text AS pending
    FROM seller_financial_ledger_entries
    WHERE seller_id = ${input.sellerId}
      AND currency_code = ${input.currencyCode}
      AND order_id = ${input.orderId}
  `);
  const orderPending = BigInt(String((orderPendingResult.rows[0] as Record<string, unknown> | undefined)?.pending ?? '0'));
  if (amount > orderPending) {
    throw new AppError(409, 'PAYOUT_EXCEEDS_ORDER_PENDING', 'مبلغ تسویه از درآمد در انتظار همین سفارش بیشتر است.');
  }

  const posted = await postJournal(tx, journalInput);
  if (!posted.created) return posted.id;
  const journalId = posted.id;

  await tx.execute(sql`
    INSERT INTO seller_financial_ledger_entries
      (book_id, seller_id, currency_code, journal_id, entry_type, direction,
       amount_minor, pending_delta_minor, settled_delta_minor, order_id, idempotency_key,
       description, metadata)
    VALUES
      (${Number(row.id)}, ${input.sellerId}, ${input.currencyCode}, ${journalId}, 'settlement', 'out',
       ${amount.toString()}::numeric, -${amount.toString()}::numeric, ${amount.toString()}::numeric,
       ${input.orderId}, ${input.idempotencyKey + ':seller-ledger'}, ${input.description},
       ${JSON.stringify({ payoutEvidenceRef: input.payoutEvidenceRef })}::jsonb)
  `);
  return journalId;
}


/**
 * Posts a verified order refund against that order's remaining pending and
 * settled seller income. A post-settlement portion becomes a seller receivable
 * (1110), never a negative seller payable.
 */
export async function recordVerifiedSellerRefund(
  tx: LedgerTx,
  input: {
    sellerId: number;
    orderId: number;
    orderItemId: number;
    refundReference: string;
    orderNumber: string;
    currencyCode: FinancialCurrency;
    grossRefundMinor: string;
    sellerNetRefundMinor: string;
    commissionRefundMinor: string;
    refundEvidenceRef: string;
    idempotencyKey: string;
  },
): Promise<number> {
  const gross = positiveMinor(input.grossRefundMinor, 'مبلغ کل بازپرداخت');
  const sellerNet = input.sellerNetRefundMinor === '0' ? 0n : positiveMinor(input.sellerNetRefundMinor, 'سهم فروشنده از بازپرداخت');
  const commission = input.commissionRefundMinor === '0' ? 0n : positiveMinor(input.commissionRefundMinor, 'برگشت کمیسیون');
  if (sellerNet + commission !== gross || !input.refundEvidenceRef.trim() || !input.refundReference.trim()) {
    throw new AppError(400, 'INVALID_REFUND_ALLOCATION', 'تقسیم بازپرداخت بین سهم فروشنده و کمیسیون باید دقیقاً با مبلغ کل برابر باشد و مدرک معتبر داشته باشد.');
  }

  const prior = await tx.execute(sql`
    SELECT id, currency_code, reference_type, reference_id, description, metadata
    FROM accounting_journals WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1
  `);
  if (prior.rows.length > 0) {
    const row = prior.rows[0] as Record<string, unknown>;
    if (
      row.currency_code !== input.currencyCode ||
      row.reference_type !== 'verified_seller_refund' ||
      row.reference_id !== input.refundReference ||
      stableMetadataJson(row.metadata) !== stableMetadataJson({
        sellerId: input.sellerId,
        orderId: input.orderId,
        orderItemId: input.orderItemId,
        refundEvidenceRef: input.refundEvidenceRef,
        grossRefundMinor: gross.toString(),
        sellerNetRefundMinor: sellerNet.toString(),
        commissionRefundMinor: commission.toString(),
      })
    ) {
      throw new AppError(409, 'REFUND_IDEMPOTENCY_CONFLICT', 'کلید تکرار بازپرداخت با سند دیگری استفاده شده است.');
    }
    return Number(row.id);
  }

  const bookResult = await tx.execute(sql`
    SELECT id FROM seller_financial_books
    WHERE seller_id = ${input.sellerId} AND currency_code = ${input.currencyCode}
    FOR UPDATE
  `);
  const book = bookResult.rows[0] as Record<string, unknown> | undefined;
  if (!book) throw new AppError(404, 'SELLER_FINANCIAL_BOOK_MISSING', 'دفتر مالی فروشنده یافت نشد.');

  const itemRemainingResult = await tx.execute(sql`
    SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount_minor ELSE -amount_minor END), 0)::text AS remaining
    FROM seller_financial_ledger_entries
    WHERE seller_id = ${input.sellerId}
      AND currency_code = ${input.currencyCode}
      AND order_id = ${input.orderId}
      AND order_item_id = ${input.orderItemId}
      AND entry_type IN ('gross_sale', 'commission', 'refund', 'refund_commission_reversal')
  `);
  const itemRemaining = BigInt(String((itemRemainingResult.rows[0] as Record<string, unknown> | undefined)?.remaining ?? '0'));
  if (itemRemaining < sellerNet) {
    throw new AppError(409, 'REFUND_EXCEEDS_ITEM_SELLER_INCOME', 'سهم بازپرداخت از درآمد باقی‌مانده این قلم سفارش بیشتر است.');
  }

  const commissionRemainingResult = await tx.execute(sql`
    SELECT COALESCE(SUM(
      CASE
        WHEN entry_type = 'commission' THEN CASE WHEN direction = 'out' THEN amount_minor ELSE -amount_minor END
        WHEN entry_type = 'refund_commission_reversal' THEN CASE WHEN direction = 'in' THEN -amount_minor ELSE amount_minor END
        ELSE 0
      END
    ), 0)::text AS remaining
    FROM seller_financial_ledger_entries
    WHERE seller_id = ${input.sellerId}
      AND currency_code = ${input.currencyCode}
      AND order_id = ${input.orderId}
      AND order_item_id = ${input.orderItemId}
      AND entry_type IN ('commission', 'refund_commission_reversal')
  `);
  const commissionRemaining = BigInt(String((commissionRemainingResult.rows[0] as Record<string, unknown> | undefined)?.remaining ?? '0'));
  if (commission > commissionRemaining) {
    throw new AppError(409, 'REFUND_EXCEEDS_ITEM_COMMISSION', 'مبلغ برگشت کمیسیون از کمیسیون باقی‌مانده این قلم سفارش بیشتر است.');
  }

  const orderBalances = await tx.execute(sql`
    SELECT COALESCE(SUM(pending_delta_minor), 0)::text AS pending,
           COALESCE(SUM(settled_delta_minor), 0)::text AS settled
    FROM seller_financial_ledger_entries
    WHERE seller_id = ${input.sellerId}
      AND currency_code = ${input.currencyCode}
      AND order_id = ${input.orderId}
  `);
  const balance = orderBalances.rows[0] as Record<string, unknown> | undefined;
  const pending = BigInt(String(balance?.pending ?? '0'));
  const settled = BigInt(String(balance?.settled ?? '0'));
  if (pending < 0n || settled < 0n || sellerNet > pending + settled) {
    throw new AppError(409, 'REFUND_EXCEEDS_SELLER_ORDER_INCOME', 'سهم بازپرداخت فروشنده از درآمد باقی‌مانده همین سفارش بیشتر است.');
  }

  const pendingRefund = sellerNet < pending ? sellerNet : pending;
  const settledRefund = sellerNet - pendingRefund;
  const lines: JournalLineInput[] = [];
  if (pendingRefund > 0n) {
    lines.push({
      accountCode: '2000',
      sellerId: input.sellerId,
      debitMinor: pendingRefund.toString(),
      creditMinor: '0',
      memo: `کسر درآمد در انتظار تسویه بابت بازپرداخت ${input.refundReference}`,
    });
  }
  if (settledRefund > 0n) {
    lines.push({
      accountCode: '1110',
      sellerId: input.sellerId,
      debitMinor: settledRefund.toString(),
      creditMinor: '0',
      memo: `مطالبه از فروشنده بابت بازپرداخت پس از تسویه ${input.refundReference}`,
    });
  }
  if (commission > 0n) {
    lines.push({
      accountCode: '4010',
      debitMinor: commission.toString(),
      creditMinor: '0',
      memo: `برگشت کمیسیون سفارش ${input.orderNumber}`,
    });
  }
  lines.push({
    accountCode: '1010',
    debitMinor: '0',
    creditMinor: gross.toString(),
    memo: `خروج وجه بازپرداخت تأییدشده از حساب واسط ${input.orderNumber}`,
  });

  const posted = await postJournal(tx, {
    currencyCode: input.currencyCode,
    referenceType: 'verified_seller_refund',
    referenceId: input.refundReference,
    description: `بازپرداخت تأییدشده سفارش ${input.orderNumber}`,
    idempotencyKey: input.idempotencyKey,
    metadata: {
      sellerId: input.sellerId,
      orderId: input.orderId,
      orderItemId: input.orderItemId,
      refundEvidenceRef: input.refundEvidenceRef,
      grossRefundMinor: gross.toString(),
      sellerNetRefundMinor: sellerNet.toString(),
      commissionRefundMinor: commission.toString(),
    },
    lines,
  });
  if (!posted.created) return posted.id;

  await tx.execute(sql`
    INSERT INTO seller_financial_ledger_entries
      (book_id, seller_id, currency_code, journal_id, entry_type, direction,
       amount_minor, pending_delta_minor, settled_delta_minor, order_id,
       order_item_id, idempotency_key, description, metadata)
    VALUES
      (${Number(book.id)}, ${input.sellerId}, ${input.currencyCode}, ${posted.id}, 'refund', 'out',
       ${gross.toString()}::numeric, -${pendingRefund.toString()}::numeric,
       -${settledRefund.toString()}::numeric, ${input.orderId}, ${input.orderItemId},
       ${input.idempotencyKey + ':seller-ledger-gross'}, ${'مبلغ ناخالص بازپرداخت سفارش ' + input.orderNumber},
       ${JSON.stringify({ refundEvidenceRef: input.refundEvidenceRef, refundReference: input.refundReference })}::jsonb)
  `);
  if (commission > 0n) {
    await tx.execute(sql`
      INSERT INTO seller_financial_ledger_entries
        (book_id, seller_id, currency_code, journal_id, entry_type, direction,
         amount_minor, pending_delta_minor, settled_delta_minor, order_id,
         order_item_id, idempotency_key, description, metadata)
      VALUES
        (${Number(book.id)}, ${input.sellerId}, ${input.currencyCode}, ${posted.id}, 'refund_commission_reversal', 'in',
         ${commission.toString()}::numeric, 0, 0, ${input.orderId}, ${input.orderItemId},
         ${input.idempotencyKey + ':seller-ledger-commission'}, ${'برگشت کمیسیون سفارش ' + input.orderNumber},
         ${JSON.stringify({ refundEvidenceRef: input.refundEvidenceRef, refundReference: input.refundReference, commissionRefundMinor: commission.toString() })}::jsonb)
    `);
  }
  return posted.id;
}

/**
 * Creates a new immutable reversal journal and linked seller-ledger movements.
 * It never edits or deletes the source document. A reversal is rejected if it
 * would make a seller's pending or settled income negative.
 */
export async function reverseAccountingJournal(
  tx: LedgerTx,
  input: {
    journalId: number;
    idempotencyKey: string;
    reason: string;
  },
): Promise<number> {
  if (!Number.isSafeInteger(input.journalId) || input.journalId <= 0 || input.reason.trim().length < 5) {
    throw new AppError(400, 'INVALID_REVERSAL_REQUEST', 'شناسه سند و علت اصلاح معتبر الزامی است.');
  }

  const sourceResult = await tx.execute(sql`
    SELECT id, journal_number, currency_code, status, reversal_of
    FROM accounting_journals WHERE id = ${input.journalId}
    FOR UPDATE
  `);
  const source = sourceResult.rows[0] as Record<string, unknown> | undefined;
  if (!source || source.status !== 'posted') {
    throw new AppError(404, 'JOURNAL_NOT_FOUND', 'سند حسابداری قطعی یافت نشد.');
  }

  const priorReversal = await tx.execute(sql`
    SELECT id, idempotency_key, metadata FROM accounting_journals
    WHERE reversal_of = ${input.journalId} LIMIT 1
  `);
  if (priorReversal.rows.length > 0) {
    const prior = priorReversal.rows[0] as Record<string, unknown>;
    const priorMetadata = typeof prior.metadata === 'string' ? JSON.parse(String(prior.metadata)) as Record<string, unknown> : (prior.metadata ?? {}) as Record<string, unknown>;
    if (prior.idempotency_key !== input.idempotencyKey || priorMetadata.reason !== input.reason.trim()) {
      throw new AppError(409, 'JOURNAL_ALREADY_REVERSED', 'این سند قبلاً با یک سند معکوس دیگر بسته شده است.');
    }
    return Number(prior.id);
  }

  const sourceLinesResult = await tx.execute(sql`
    SELECT a.account_code, l.seller_id,
           l.debit_minor::text AS debit_minor,
           l.credit_minor::text AS credit_minor,
           COALESCE(l.memo, '') AS memo
    FROM accounting_journal_lines l
    JOIN accounting_accounts a ON a.id = l.account_id
    WHERE l.journal_id = ${input.journalId}
    ORDER BY l.id
  `);
  const sourceLines = sourceLinesResult.rows as Array<Record<string, unknown>>;
  if (sourceLines.length < 2) {
    throw new AppError(409, 'JOURNAL_LINES_MISSING', 'سند مبدا ردیف‌های کافی برای معکوس‌سازی ندارد.');
  }

  const sourceLedgerResult = await tx.execute(sql`
    SELECT e.id, e.book_id, e.seller_id, e.currency_code, e.entry_type, e.direction,
           e.order_id, e.order_item_id, e.amount_minor::text AS amount_minor,
           e.pending_delta_minor::text AS pending_delta_minor,
           e.settled_delta_minor::text AS settled_delta_minor,
           e.idempotency_key
    FROM seller_financial_ledger_entries e
    WHERE e.journal_id = ${input.journalId}
    ORDER BY e.id
  `);
  const sourceLedger = sourceLedgerResult.rows as Array<Record<string, unknown>>;

  const sellerNetById = new Map<number, bigint>();
  for (const entry of sourceLedger) {
    const sellerId = Number(entry.seller_id);
    const amount = BigInt(String(entry.amount_minor));
    const signed = entry.direction === 'in' ? amount : -amount;
    sellerNetById.set(sellerId, (sellerNetById.get(sellerId) ?? 0n) + signed);
  }

  const reversalLines: JournalLineInput[] = [];
  for (const line of sourceLines) {
    if (line.account_code !== '2000' || line.seller_id != null) {
      reversalLines.push({
        accountCode: String(line.account_code),
        sellerId: line.seller_id == null ? null : Number(line.seller_id),
        debitMinor: String(line.credit_minor),
        creditMinor: String(line.debit_minor),
        memo: `معکوس سند #${input.journalId}: ${String(line.memo)}`,
      });
      continue;
    }

    // Legacy seller-payable control lines did not carry seller IDs. Recover
    // their sub-ledger split from the immutable movements of the source journal.
    const sellers = [...sellerNetById.entries()].filter(([, net]) => net !== 0n);
    const sourceNet = BigInt(String(line.credit_minor)) - BigInt(String(line.debit_minor));
    const sellerNet = sellers.reduce((sum, [, net]) => sum + net, 0n);
    if (sellerNet !== sourceNet || sellers.length === 0) {
      throw new AppError(409, 'SELLER_SUBLEDGER_RECONCILIATION_FAILED', 'تفکیک حساب پرداختنی فروشندگان با دفتر معین سند مبدا مطابقت ندارد.');
    }
    for (const [sellerId, net] of sellers.sort(([a], [b]) => a - b)) {
      reversalLines.push({
        accountCode: '2000',
        sellerId,
        debitMinor: net > 0n ? net.toString() : '0',
        creditMinor: net < 0n ? (-net).toString() : '0',
        memo: `معکوس حساب فروشنده #${sellerId} از سند #${input.journalId}`,
      });
    }
  }

  const posted = await postJournal(tx, {
    currencyCode: String(source.currency_code) as FinancialCurrency,
    referenceType: 'journal_reversal',
    referenceId: String(input.journalId),
    description: `سند معکوس #${input.journalId} — ${input.reason.trim()}`,
    idempotencyKey: input.idempotencyKey,
    metadata: { reversesJournalId: input.journalId, reason: input.reason.trim() },
    lines: reversalLines,
  });
  if (!posted.created) return posted.id;

  // Lock all affected seller books in deterministic seller-ID order before
  // applying movements; concurrent reversals then cannot deadlock on book order.
  const affectedSellerIds = [...new Set(sourceLedger.map((entry) => Number(entry.seller_id)))].sort((a, b) => a - b);
  for (const sellerId of affectedSellerIds) {
    await tx.execute(sql`
      SELECT id FROM seller_financial_books
      WHERE seller_id = ${sellerId} AND currency_code = ${String(source.currency_code)}
      FOR UPDATE
    `);
  }

  // Positive pending reversals are applied first so the book never temporarily
  // crosses below zero while reversing a multi-line sale.
  const sortedLedger = [...sourceLedger].sort((a, b) => {
    const deltaA = -BigInt(String(a.pending_delta_minor));
    const deltaB = -BigInt(String(b.pending_delta_minor));
    return deltaA === deltaB ? Number(a.id) - Number(b.id) : deltaA > deltaB ? -1 : 1;
  });

  for (const entry of sortedLedger) {
    const pendingDelta = -BigInt(String(entry.pending_delta_minor));
    const settledDelta = -BigInt(String(entry.settled_delta_minor));
    const amount = BigInt(String(entry.amount_minor));
    const sellerId = Number(entry.seller_id);
    const bookId = Number(entry.book_id);

    const bookResult = await tx.execute(sql`
      SELECT pending_settlement_minor::text AS pending,
             settled_income_minor::text AS settled
      FROM seller_financial_books
      WHERE id = ${bookId} AND seller_id = ${sellerId}
      FOR UPDATE
    `);
    const book = bookResult.rows[0] as Record<string, unknown> | undefined;
    if (!book) throw new AppError(409, 'SELLER_FINANCIAL_BOOK_MISSING', 'دفتر مالی فروشنده برای سند معکوس یافت نشد.');
    if (BigInt(String(book.pending)) + pendingDelta < 0n || BigInt(String(book.settled)) + settledDelta < 0n) {
      throw new AppError(409, 'REVERSAL_EXCEEDS_SELLER_INCOME', 'ابتدا باید تسویه مرتبط معکوس یا مبلغ قابل برگشت از فروشنده وصول شود.');
    }

    await tx.execute(sql`
      INSERT INTO seller_financial_ledger_entries
        (book_id, seller_id, currency_code, journal_id, entry_type, direction,
         amount_minor, pending_delta_minor, settled_delta_minor, order_id,
         order_item_id, reversal_of, idempotency_key, description, metadata)
      VALUES
        (${bookId}, ${sellerId}, ${String(entry.currency_code)}, ${posted.id}, ${String(entry.entry_type)},
         ${entry.direction === 'in' ? 'out' : 'in'}, ${amount.toString()}::numeric,
         ${pendingDelta.toString()}::numeric, ${settledDelta.toString()}::numeric,
         ${entry.order_id == null ? null : Number(entry.order_id)}, ${entry.order_item_id == null ? null : Number(entry.order_item_id)}, ${Number(entry.id)}, ${input.idempotencyKey + ':reverse:' + entry.id},
         ${'معکوس حرکت دفترکل سند #' + input.journalId},
         ${JSON.stringify({ reversesLedgerEntryId: Number(entry.id), reason: input.reason.trim() })}::jsonb)
    `);
  }

  return posted.id;
}
