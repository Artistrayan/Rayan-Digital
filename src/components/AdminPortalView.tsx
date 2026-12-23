import React, { useEffect, useState } from 'react';
import { ROLE_CODES, type RoleCode } from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, formatUSD, type AuthSessionState } from '../lib/api.ts';
import { ManualFxRatePanel } from './ManualFxRatePanel.tsx';

interface ReconciliationTransaction {
  id: number;
  orderId: number;
  orderNumber: string;
  provider: string;
  amountIrr: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  orderStatus: string;
  orderPaymentStatus: string;
}

interface DuplicatePaymentTransaction extends ReconciliationTransaction {
  referenceId: string | null;
  manualReviewStatus?: string;
  manualReviewNote?: string | null;
  manualReviewedAt?: string | null;
}

interface OverviewMetrics {
  usersCount: number;
  sellersCount: number;
  productsCount: number;
  ordersCount: number;
  pendingSellersCount: number;
  pendingProductsCount: number;
  pendingPayoutsCount: number;
  openDisputesCount: number;
  duplicatePaymentsCount?: number;
  quarantinedAssetsCount?: number;
  grossSalesIrr?: number;
  platformCommissionIrr?: number;
  refundedIrr?: number;
}

interface SellerBookAdminRow {
  bookId: number;
  sellerId: number;
  shopName: string;
  currencyCode: 'IRR' | 'USD' | 'USDT';
  totalInMinor: string;
  totalOutMinor: string;
  bookBalanceMinor: string;
  pendingSettlementMinor: string;
  settledIncomeMinor: string;
  updatedAt: string;
}

function formatFinancialMinor(minor: string, currency: 'IRR' | 'USD' | 'USDT'): string {
  const digits = currency === 'IRR' ? 0 : currency === 'USD' ? 2 : 6;
  const rawAmount = BigInt(minor || '0');
  const negative = rawAmount < 0n;
  const amount = negative ? -rawAmount : rawAmount;
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${negative ? '-' : ''}${whole}.${fraction} ${currency}`;
}

interface AccountingJournalRow {
  id: number;
  journalNumber: string;
  currencyCode: 'IRR' | 'USD' | 'USDT';
  referenceType: string | null;
  referenceId: string | null;
  description: string;
  status: string;
  postedAt: string | null;
  createdAt: string;
  reversalOf: number | null;
  reversedByJournalId: number | null;
  lines: Array<{
    accountCode: string;
    accountName: string;
    sellerId: number | null;
    debitMinor: string;
    creditMinor: string;
    memo: string | null;
  }>;
}

interface CompanyFinancialSummaryRow {
  currencyCode: 'IRR' | 'USD' | 'USDT';
  companyRevenueMinor: string;
  sellerNetPayableMinor: string;
  sellerReceivableMinor: string;
  customerFundsHeldMinor: string;
}

interface LedgerReconciliationReport {
  generatedAt: string;
  healthy: boolean;
  discrepancies: Array<{ account: string; computedBalanceIrr: number; latestBalanceAfterIrr: number; diffIrr: number }>;
  accounts: Array<{
    label: string;
    creditsIrr: number;
    debitsIrr: number;
    computedBalanceIrr: number;
    balanced: boolean;
    entryCount: number;
  }>;
  orderTotals: { grossVerifiedIrr: number; commissionVerifiedIrr: number; sellerNetVerifiedIrr: number };
  duplicatePayments: { count: number; totalIrr: number };
}

type AdminTab = 'overview' | 'users' | 'sellers' | 'catalog' | 'orders' | 'finance' | 'reviews' | 'security';

export function AdminPortalView({ session }: { session: AuthSessionState | null }) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [queuesStatus, setQueuesStatus] = useState<{ configured: boolean; workersRunning: number } | null>(null);
  const [users, setUsers] = useState<Array<{ id: number; email: string; fullName: string; roleCode: RoleCode; isActive: boolean; emailVerified: boolean }>>([]);
  const [sellers, setSellers] = useState<Array<{ id: number; shopName: string; shopSlug: string; status: string; kycStatus: string; commissionBps: number }>>([]);
  const [categories, setCategories] = useState<Array<{ id: number; nameFa: string; slug: string; parentId: number | null; attributes: Array<{ id: number; key: string; labelFa: string; fieldType: string }> }>>([]);
  const [products, setProducts] = useState<Array<{ id: number; title: string; status: string; priceIrr: number }>>([]);
  const [orders, setOrders] = useState<Array<{ id: number; orderNumber: string; status: string; paymentStatus: string; totalIrr: number; createdAt: string }>>([]);
  const [disputes, setDisputes] = useState<Array<{ id: number; orderId: number; orderItemId: number; reason: string; status: string; resolution: string | null }>>([]);
  const [refunds, setRefunds] = useState<Array<{ id: number; orderId: number; refundType: string; amountIrr: number; reason: string; status: string }>>([]);
  const [ledgerReport, setLedgerReport] = useState<LedgerReconciliationReport | null>(null);
  const [sellerBooks, setSellerBooks] = useState<SellerBookAdminRow[]>([]);
  const [companyFinancialSummary, setCompanyFinancialSummary] = useState<CompanyFinancialSummaryRow[]>([]);
  const [accountingJournals, setAccountingJournals] = useState<AccountingJournalRow[]>([]);
  const [reversalJournalId, setReversalJournalId] = useState<number | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [assets, setAssets] = useState<Array<{ id: number; productId: number; originalFilename: string; scanStatus: string; scanEngine: string | null; scanSummary: string | null }>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<{ id: number; action: string; targetType: string; targetId: string; createdAt: string }>>([]);
  const [stalePayments, setStalePayments] = useState<ReconciliationTransaction[]>([]);
  const [duplicatePayments, setDuplicatePayments] = useState<DuplicatePaymentTransaction[]>([]);
  const [reviewQueue, setReviewQueue] = useState<Array<{ id: number; productTitle: string; buyerName: string; buyerEmail: string; rating: number; title: string | null; body: string; createdAt: string }>>([]);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reconciliationBusyId, setReconciliationBusyId] = useState<number | null>(null);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [duplicateNoteMap, setDuplicateNoteMap] = useState<Record<number, string>>({});
  const [duplicateBusyId, setDuplicateBusyId] = useState<number | null>(null);

  // Forms
  const [catNameFa, setCatNameFa] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catParentId, setCatParentId] = useState('');
  const [attrCatId, setAttrCatId] = useState('');
  const [attrKey, setAttrKey] = useState('');
  const [attrLabelFa, setAttrLabelFa] = useState('');
  const [attrType, setAttrType] = useState<'text' | 'number' | 'boolean' | 'select' | 'url'>('text');
  const [attrRequired, setAttrRequired] = useState(false);
  const [attrFilterable, setAttrFilterable] = useState(false);
  const [bootstrapStatus, setBootstrapStatus] = useState<{ claimed: boolean; configured: boolean } | null>(null);
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');
  const [bootstrapBusy, setBootstrapBusy] = useState(false);

  const isAdmin = Boolean(session?.permissions.includes('admin:audit_read'));
  const canReconcilePayments = Boolean(session?.permissions.includes('admin:payments_reconcile'));
  const canModerateReviews = Boolean(session?.permissions.includes('admin:reviews_moderate'));

  const loadAdminData = async () => {
    if (!isAdmin) return;
    try {
      const [ov, sel, prod, logs, cats, qStat] = await Promise.all([
        apiRequest<{ metrics: OverviewMetrics }>('/admin/overview'),
        apiRequest<{ sellers: typeof sellers }>('/sellers/admin/list'),
        apiRequest<{ products: typeof products }>('/products?includeAllStatuses=true&pageSize=50'),
        apiRequest<{ logs: typeof auditLogs }>('/admin/audit-logs'),
        apiRequest<{ categories: typeof categories }>('/categories?includeInactive=true'),
        apiRequest<{ configured: boolean; workersRunning: number }>('/admin/jobs/status').catch(() => null),
      ]);
      setMetrics(ov.metrics);
      setSellers(sel.sellers);
      setProducts(prod.products);
      setAuditLogs(logs.logs);
      setCategories(cats.categories);
      if (qStat) setQueuesStatus(qStat);

      const [uRes, oRes, dRes, rRes, lRes, aRes, reviewRes, booksRes, companySummaryRes, journalsRes] = await Promise.all([
        apiRequest<{ users: typeof users }>('/admin/users').catch(() => null),
        apiRequest<{ orders: typeof orders }>('/admin/orders').catch(() => null),
        apiRequest<{ disputes: typeof disputes }>('/admin/disputes').catch(() => null),
        apiRequest<{ refunds: typeof refunds }>('/admin/refunds').catch(() => null),
        apiRequest<LedgerReconciliationReport>('/ledger/reconciliation').catch(() => null),
        apiRequest<{ assets: typeof assets }>('/admin/assets').catch(() => null),
        canModerateReviews ? apiRequest<{ reviews: typeof reviewQueue }>('/admin/reviews?status=pending').catch(() => null) : Promise.resolve(null),
        session?.permissions.includes('admin:ledger_read') ? apiRequest<{ books: SellerBookAdminRow[] }>('/accounting/seller-books').catch(() => null) : Promise.resolve(null),
        session?.permissions.includes('admin:ledger_read') ? apiRequest<{ summary: CompanyFinancialSummaryRow[] }>('/accounting/company-summary').catch(() => null) : Promise.resolve(null),
        session?.permissions.includes('admin:ledger_read') ? apiRequest<{ journals: AccountingJournalRow[] }>('/accounting/journals?limit=100').catch(() => null) : Promise.resolve(null),
      ]);
      if (uRes) setUsers(uRes.users);
      if (oRes) setOrders(oRes.orders);
      if (dRes) setDisputes(dRes.disputes);
      if (rRes) setRefunds(rRes.refunds);
      if (lRes) setLedgerReport(lRes);
      if (aRes) setAssets(aRes.assets);
      if (reviewRes) setReviewQueue(reviewRes.reviews);
      if (booksRes) setSellerBooks(booksRes.books);
      if (companySummaryRes) setCompanyFinancialSummary(companySummaryRes.summary);
      if (journalsRes) setAccountingJournals(journalsRes.journals);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت اطلاعات مدیریت.');
    }
  };

  const loadPaymentReconciliation = async () => {
    if (!canReconcilePayments) return;
    setReconciliationLoading(true);
    try {
      const [pending, duplicates] = await Promise.all([
        apiRequest<{ transactions: ReconciliationTransaction[] }>(
          '/payments/reconciliation/initiated?staleMinutes=15&limit=100',
        ),
        apiRequest<{ transactions: DuplicatePaymentTransaction[] }>(
          '/payments/duplicate-payments?limit=100',
        ),
      ]);
      setStalePayments(pending.transactions);
      setDuplicatePayments(duplicates.transactions);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت وضعیت تطبیق پرداخت‌ها.');
    } finally {
      setReconciliationLoading(false);
    }
  };

  useEffect(() => {
    apiRequest<{ claimed: boolean; configured: boolean }>('/auth/bootstrap-admin/status')
      .then(setBootstrapStatus)
      .catch(() => setBootstrapStatus(null));
  }, []);

  useEffect(() => {
    loadAdminData();
  }, [isAdmin, canModerateReviews]);

  useEffect(() => {
    loadPaymentReconciliation();
  }, [canReconcilePayments]);

  if (!isAdmin) {
    const canAttemptBootstrap = Boolean(session && bootstrapStatus?.configured && !bootstrapStatus.claimed);
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-900 text-2xl text-white">R</div>
        <h2 className="text-lg font-bold text-slate-900">مرکز مدیریت رایان</h2>
        {canAttemptBootstrap ? (
          <form
            className="space-y-4 text-right"
            onSubmit={async (event) => {
              event.preventDefault();
              setError(null);
              setNotice(null);
              setBootstrapBusy(true);
              try {
                await apiRequest<{ roleCode: string; permissions: string[] }>('/auth/bootstrap-admin', {
                  method: 'POST',
                  body: JSON.stringify({ passcode: bootstrapPasscode }),
                });
                setBootstrapPasscode('');
                window.location.reload();
              } catch (err) {
                setError(err instanceof ApiClientError ? err.message : 'راه‌اندازی مدیر ارشد انجام نشد.');
              } finally {
                setBootstrapBusy(false);
              }
            }}
          >
            <p className="text-sm leading-7 text-slate-600">
              راه‌اندازی یک‌باره مدیر ارشد فعال است. فقط حساب دارای ایمیل تأییدشده و مجاز در تنظیمات سرور می‌تواند این مرحله را تکمیل کند.
            </p>
            <label htmlFor="admin-bootstrap-passcode" className="block text-xs font-semibold text-slate-700">کد راه‌اندازی مدیر ارشد</label>
            <input
              id="admin-bootstrap-passcode"
              type="password"
              autoComplete="one-time-code"
              required
              minLength={16}
              value={bootstrapPasscode}
              onChange={(event) => setBootstrapPasscode(event.target.value)}
              dir="ltr"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-left text-sm tracking-widest outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
              placeholder="کد تنظ