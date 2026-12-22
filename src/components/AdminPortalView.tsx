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
  currencyCode: 'USD' | 'USDT';
  totalInMinor: string;
  totalOutMinor: string;
  bookBalanceMinor: string;
  pendingSettlementMinor: string;
  settledIncomeMinor: string;
  updatedAt: string;
}

function formatFinancialMinor(minor: string, currency: 'USD' | 'USDT'): string {
  const digits = currency === 'USD' ? 2 : 6;
  const amount = BigInt(minor || '0');
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${whole}.${fraction} ${currency}`;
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
  const [payouts, setPayouts] = useState<Array<{ id: number; sellerId: number; amountIrr: number; shebaSnapshot: string; status: string; bankReference: string | null }>>([]);
  const [ledgerReport, setLedgerReport] = useState<LedgerReconciliationReport | null>(null);\n  const [sellerBooks, setSellerBooks] = useState<SellerBookAdminRow[]>([]);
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
  const [payoutRefMap, setPayoutRefMap] = useState<Record<number, string>>({});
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

      const [uRes, oRes, dRes, rRes, lRes, aRes, reviewRes, booksRes] = await Promise.all([
        apiRequest<{ users: typeof users }>('/admin/users').catch(() => null),
        apiRequest<{ orders: typeof orders }>('/admin/orders').catch(() => null),
        apiRequest<{ disputes: typeof disputes }>('/admin/disputes').catch(() => null),
        apiRequest<{ refunds: typeof refunds }>('/admin/refunds').catch(() => null),
        apiRequest<{ payouts: typeof payouts }>('/ledger/payouts/admin').catch(() => null),
        apiRequest<LedgerReconciliationReport>('/ledger/reconciliation').catch(() => null),
        apiRequest<{ assets: typeof assets }>('/admin/assets').catch(() => null),
        canModerateReviews ? apiRequest<{ reviews: typeof reviewQueue }>('/admin/reviews?status=pending').catch(() => null) : Promise.resolve(null),\n        session?.permissions.includes('admin:ledger_read') ? apiRequest<{ books: SellerBookAdminRow[] }>('/accounting/seller-books').catch(() => null) : Promise.resolve(null),
      ]);
      if (uRes) setUsers(uRes.users);
      if (oRes) setOrders(oRes.orders);
      if (dRes) setDisputes(dRes.disputes);
      if (rRes) setRefunds(rRes.refunds);
      if (pRes) setPayouts(pRes.payouts);
      if (lRes) setLedgerReport(lRes);
      if (aRes) setAssets(aRes.assets);
      if (reviewRes) setReviewQueue(reviewRes.reviews);\n      if (booksRes) setSellerBooks(booksRes.books);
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
              placeholder="کد تنظیم‌شده در Cloudflare"
            />
            <button type="submit" disabled={bootstrapBusy || bootstrapPasscode.length < 16} className="w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
              {bootstrapBusy ? 'در حال ثبت امن مدیر ارشد…' : 'تکمیل راه‌اندازی مدیر ارشد'}
            </button>
          </form>
        ) : (
          <p className="text-sm leading-7 text-slate-600">
            {bootstrapStatus?.claimed
              ? 'مدیر ارشد کل قبلاً ثبت شده است. این حساب مجوز ورود به پنل مدیریت را ندارد.'
              : bootstrapStatus?.configured === false
                ? 'راه‌اندازی مدیر ارشد هنوز در تنظیمات امن سرور کامل نشده است.'
                : 'برای ورود به پنل مدیریت، ابتدا با حساب مجاز وارد شوید.'}
          </p>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
      </div>
    );
  }

  const verifyStalePayment = async (id: number) => {
    setError(null);
    setNotice(null);
    setReconciliationBusyId(id);
    try {
      const result = await apiRequest<{
        verified: boolean;
        duplicatePayment?: boolean;
        requiresManualReview?: boolean;
        pendingVerification?: boolean;
      }>(`/payments/reconciliation/${id}/verify`, { method: 'POST' });
      if (result.duplicatePayment || result.requiresManualReview) {
        setNotice(`پرداخت شماره ${id} تکراری تشخیص داده شد و برای بررسی دستی علامت‌گذاری شد.`);
      } else if (result.verified) {
        setNotice(`پرداخت شماره ${id} با تأیید درگاه تطبیق داده شد.`);
      } else if (result.pendingVerification) {
        setNotice(`درگاه هنوز نتیجه قطعی نداده است؛ تراکنش ${id} در انتظار بررسی باقی ماند.`);
      } else {
        setNotice(`وضعیت تراکنش ${id} تغییر نکرد.`);
      }
      await loadPaymentReconciliation();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی مجدد پرداخت.');
    } finally {
      setReconciliationBusyId(null);
    }
  };

  const reviewDuplicatePayment = async (
    id: number,
    status: 'in_review' | 'resolved' | 'closed_no_refund',
  ) => {
    const reviewNote = (duplicateNoteMap[id] || '').trim();
    if (reviewNote.length < 5) {
      setError('برای ثبت نتیجه بررسی پرداخت تکراری، حداقل ۵ کاراکتر توضیح وارد کنید.');
      return;
    }
    setError(null);
    setNotice(null);
    setDuplicateBusyId(id);
    try {
      await apiRequest(`/payments/duplicate-payments/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewNote }),
      });
      setNotice(`وضعیت بررسی پرداخت تکراری #${id} به‌روزرسانی شد.`);
      setDuplicateNoteMap((prev) => ({ ...prev, [id]: '' }));
      await loadPaymentReconciliation();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت بررسی پرداخت تکراری.');
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const runExpireOrdersJob = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ expiredOrderIds: number[]; releasedLicenseKeysCount: number }>(
        '/admin/jobs/expire-unpaid-orders',
        { method: 'POST' },
      );
      setNotice(
        `${res.expiredOrderIds.length} سفارش منقضی‌شده لغو شد و ${res.releasedLicenseKeysCount} کلید رزروشده آزاد گردید.`,
      );
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در اجرای پاکسازی سفارش‌ها.');
    }
  };

  const updateUserRole = async (userId: number, role: RoleCode, isActive: boolean) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, isActive }),
      });
      setNotice('نقش و وضعیت کاربر به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در تغییر نقش کاربر.');
    }
  };

  const reviewSeller = async (id: number, action: 'approve' | 'reject' | 'suspend' | 'activate') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/sellers/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      });
      setNotice('وضعیت فروشنده به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی فروشنده.');
    }
  };

  const reviewProduct = async (id: number, status: 'approved' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/products/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice('وضعیت محصول به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی محصول.');
    }
  };

  const createCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/categories', {
        method: 'POST',
        body: JSON.stringify({
          nameFa: catNameFa,
          slug: catSlug,
          parentId: catParentId ? Number(catParentId) : null,
          isActive: true,
          sortOrder: 10,
        }),
      });
      setCatNameFa('');
      setCatSlug('');
      setCatParentId('');
      setNotice('دسته‌بندی جدید ایجاد شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ایجاد دسته‌بندی.');
    }
  };

  const addCategoryAttribute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attrCatId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/categories/${attrCatId}/attributes`, {
        method: 'POST',
        body: JSON.stringify({
          key: attrKey,
          labelFa: attrLabelFa,
          fieldType: attrType,
          isRequired: attrRequired,
          isFilterable: attrFilterable,
        }),
      });
      setAttrKey('');
      setAttrLabelFa('');
      setNotice('ویژگی اختصاصی دسته‌بندی اضافه شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در افزودن ویژگی.');
    }
  };

  const resolveDispute = async (id: number, resolution: 'release_to_seller' | 'refund_to_buyer') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/disputes/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ resolution, adminNote: `رأی مدیر: ${resolution}` }),
      });
      setNotice('اختلاف بررسی و بسته شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی اختلاف.');
    }
  };

  const reviewRefund = async (id: number, action: 'approve' | 'reject') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/refunds/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      });
      setNotice('درخواست بازپرداخت بررسی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی بازپرداخت.');
    }
  };

rt React, { useEffect, useState } from 'react';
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
  currencyCode: 'USD' | 'USDT';
  totalInMinor: string;
  totalOutMinor: string;
  bookBalanceMinor: string;
  pendingSettlementMinor: string;
  settledIncomeMinor: string;
  updatedAt: string;
}

function formatFinancialMinor(minor: string, currency: 'USD' | 'USDT'): string {
  const digits = currency === 'USD' ? 2 : 6;
  const amount = BigInt(minor || '0');
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${whole}.${fraction} ${currency}`;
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
  const [payouts, setPayouts] = useState<Array<{ id: number; sellerId: number; amountIrr: number; shebaSnapshot: string; status: string; bankReference: string | null }>>([]);
  const [ledgerReport, setLedgerReport] = useState<LedgerReconciliationReport | null>(null);\n  const [sellerBooks, setSellerBooks] = useState<SellerBookAdminRow[]>([]);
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
  const [payoutRefMap, setPayoutRefMap] = useState<Record<number, string>>({});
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

      const [uRes, oRes, dRes, rRes, lRes, aRes, reviewRes, booksRes] = await Promise.all([
        apiRequest<{ users: typeof users }>('/admin/users').catch(() => null),
        apiRequest<{ orders: typeof orders }>('/admin/orders').catch(() => null),
        apiRequest<{ disputes: typeof disputes }>('/admin/disputes').catch(() => null),
        apiRequest<{ refunds: typeof refunds }>('/admin/refunds').catch(() => null),
        apiRequest<{ payouts: typeof payouts }>('/ledger/payouts/admin').catch(() => null),
        apiRequest<LedgerReconciliationReport>('/ledger/reconciliation').catch(() => null),
        apiRequest<{ assets: typeof assets }>('/admin/assets').catch(() => null),
        canModerateReviews ? apiRequest<{ reviews: typeof reviewQueue }>('/admin/reviews?status=pending').catch(() => null) : Promise.resolve(null),\n        session?.permissions.includes('admin:ledger_read') ? apiRequest<{ books: SellerBookAdminRow[] }>('/accounting/seller-books').catch(() => null) : Promise.resolve(null),
      ]);
      if (uRes) setUsers(uRes.users);
      if (oRes) setOrders(oRes.orders);
      if (dRes) setDisputes(dRes.disputes);
      if (rRes) setRefunds(rRes.refunds);
      if (pRes) setPayouts(pRes.payouts);
      if (lRes) setLedgerReport(lRes);
      if (aRes) setAssets(aRes.assets);
      if (reviewRes) setReviewQueue(reviewRes.reviews);\n      if (booksRes) setSellerBooks(booksRes.books);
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
              placeholder="کد تنظیم‌شده در Cloudflare"
            />
            <button type="submit" disabled={bootstrapBusy || bootstrapPasscode.length < 16} className="w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
              {bootstrapBusy ? 'در حال ثبت امن مدیر ارشد…' : 'تکمیل راه‌اندازی مدیر ارشد'}
            </button>
          </form>
        ) : (
          <p className="text-sm leading-7 text-slate-600">
            {bootstrapStatus?.claimed
              ? 'مدیر ارشد کل قبلاً ثبت شده است. این حساب مجوز ورود به پنل مدیریت را ندارد.'
              : bootstrapStatus?.configured === false
                ? 'راه‌اندازی مدیر ارشد هنوز در تنظیمات امن سرور کامل نشده است.'
                : 'برای ورود به پنل مدیریت، ابتدا با حساب مجاز وارد شوید.'}
          </p>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
      </div>
    );
  }

  const verifyStalePayment = async (id: number) => {
    setError(null);
    setNotice(null);
    setReconciliationBusyId(id);
    try {
      const result = await apiRequest<{
        verified: boolean;
        duplicatePayment?: boolean;
        requiresManualReview?: boolean;
        pendingVerification?: boolean;
      }>(`/payments/reconciliation/${id}/verify`, { method: 'POST' });
      if (result.duplicatePayment || result.requiresManualReview) {
        setNotice(`پرداخت شماره ${id} تکراری تشخیص داده شد و برای بررسی دستی علامت‌گذاری شد.`);
      } else if (result.verified) {
        setNotice(`پرداخت شماره ${id} با تأیید درگاه تطبیق داده شد.`);
      } else if (result.pendingVerification) {
        setNotice(`درگاه هنوز نتیجه قطعی نداده است؛ تراکنش ${id} در انتظار بررسی باقی ماند.`);
      } else {
        setNotice(`وضعیت تراکنش ${id} تغییر نکرد.`);
      }
      await loadPaymentReconciliation();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی مجدد پرداخت.');
    } finally {
      setReconciliationBusyId(null);
    }
  };

  const reviewDuplicatePayment = async (
    id: number,
    status: 'in_review' | 'resolved' | 'closed_no_refund',
  ) => {
    const reviewNote = (duplicateNoteMap[id] || '').trim();
    if (reviewNote.length < 5) {
      setError('برای ثبت نتیجه بررسی پرداخت تکراری، حداقل ۵ کاراکتر توضیح وارد کنید.');
      return;
    }
    setError(null);
    setNotice(null);
    setDuplicateBusyId(id);
    try {
      await apiRequest(`/payments/duplicate-payments/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewNote }),
      });
      setNotice(`وضعیت بررسی پرداخت تکراری #${id} به‌روزرسانی شد.`);
      setDuplicateNoteMap((prev) => ({ ...prev, [id]: '' }));
      await loadPaymentReconciliation();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت بررسی پرداخت تکراری.');
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const runExpireOrdersJob = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ expiredOrderIds: number[]; releasedLicenseKeysCount: number }>(
        '/admin/jobs/expire-unpaid-orders',
        { method: 'POST' },
      );
      setNotice(
        `${res.expiredOrderIds.length} سفارش منقضی‌شده لغو شد و ${res.releasedLicenseKeysCount} کلید رزروشده آزاد گردید.`,
      );
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در اجرای پاکسازی سفارش‌ها.');
    }
  };

  const updateUserRole = async (userId: number, role: RoleCode, isActive: boolean) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, isActive }),
      });
      setNotice('نقش و وضعیت کاربر به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در تغییر نقش کاربر.');
    }
  };

  const reviewSeller = async (id: number, action: 'approve' | 'reject' | 'suspend' | 'activate') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/sellers/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      });
      setNotice('وضعیت فروشنده به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی فروشنده.');
    }
  };

  const reviewProduct = async (id: number, status: 'approved' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/products/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice('وضعیت محصول به‌روزرسانی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی محصول.');
    }
  };

  const createCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/categories', {
        method: 'POST',
        body: JSON.stringify({
          nameFa: catNameFa,
          slug: catSlug,
          parentId: catParentId ? Number(catParentId) : null,
          isActive: true,
          sortOrder: 10,
        }),
      });
      setCatNameFa('');
      setCatSlug('');
      setCatParentId('');
      setNotice('دسته‌بندی جدید ایجاد شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ایجاد دسته‌بندی.');
    }
  };

  const addCategoryAttribute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attrCatId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/categories/${attrCatId}/attributes`, {
        method: 'POST',
        body: JSON.stringify({
          key: attrKey,
          labelFa: attrLabelFa,
          fieldType: attrType,
          isRequired: attrRequired,
          isFilterable: attrFilterable,
        }),
      });
      setAttrKey('');
      setAttrLabelFa('');
      setNotice('ویژگی اختصاصی دسته‌بندی اضافه شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در افزودن ویژگی.');
    }
  };

  const resolveDispute = async (id: number, resolution: 'release_to_seller' | 'refund_to_buyer') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/disputes/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ resolution, adminNote: `رأی مدیر: ${resolution}` }),
      });
      setNotice('اختلاف بررسی و بسته شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی اختلاف.');
    }
  };

  const reviewRefund = async (id: number, action: 'approve' | 'reject') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/refunds/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action }),
      });
      setNotice('درخواست بازپرداخت بررسی شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی بازپرداخت.');
    }
  };

  const reviewPayout = async (id: number, action: 'approve_and_settle' | 'reject') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/ledger/payouts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action,
          ...(action === 'approve_and_settle' ? { bankReference: payoutRefMap[id] || '' } : {}),
        }),
      });
      setNotice('وضعیت تسویه حساب فروشنده ثبت شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در پردازش تسویه.');
    }
  };

  const moderateReview = async (id: number, status: 'approved' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/admin/reviews/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, moderationNote: status === 'approved' ? 'تأیید مدیر' : 'رد توسط مدیر' }),
      });
      setNotice(status === 'approved' ? 'دیدگاه تأیید و منتشر شد.' : 'دیدگاه رد شد.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بررسی دیدگاه.');
    }
  };

  const rescanAsset = async (assetId: number) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ asset: { scanStatus: string } }>(`/admin/assets/${assetId}/rescan`, {
        method: 'POST',
      });
      setNotice(`اسکن مجدد فایل #${assetId} انجام شد · نتیجه: ${res.asset.scanStatus}`);
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در اسکن فایل.');
    }
  };

  const navTabs: Array<{ id: AdminTab; label: string }> = [
    { id: 'overview', label: 'نمای کلی و صف‌ها' },
    { id: 'users', label: 'کاربران و RBAC' },
    { id: 'sellers', label: 'فروشندگان' },
    { id: 'catalog', label: 'محصولات و دسته‌بندی' },
    { id: 'orders', label: 'سفارش‌ها، اختلاف و بازپرداخت' },
    { id: 'finance', label: 'مالی، تسویه و تطبیق' },
    ...(canModerateReviews ? [{ id: 'reviews' as const, label: 'نظرات و امتیازها' }] : []),
    { id: 'security', label: 'امنیت فایل و لاگ‌ها' },
  ];

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <h2 className="text-xl font-bold text-slate-900">پنل مدیریت و نظارت پلتفرم</h2>
        <div className="flex flex-wrap items-center gap-5 border-b border-slate-200 text-xs font-medium text-slate-600">
          {navTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`border-b-2 pb-3 transition-colors whitespace-nowrap ${
                tab === t.id ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      {tab === 'overview' && metrics && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">فروش ناخالص تأییدشده</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{formatUSD(metrics.grossSalesIrr || 0)}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">کمیسیون و فروش پلتفرم</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{formatUSD(metrics.platformCommissionIrr || 0)}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">مجموع بازپرداخت‌ها</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{formatUSD(metrics.refundedIrr || 0)}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">کاربران / فروشندگان</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{metrics.usersCount} / {metrics.sellersCount}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">محصولات / در انتظار</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{metrics.productsCount} / {metrics.pendingProductsCount}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">سفارش‌ها / اختلافات باز</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{metrics.ordersCount} / {metrics.openDisputesCount}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">تسویه‌های در انتظار</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">{metrics.pendingPayoutsCount}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">پرداخت تکراری / فایل قرنطینه</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">
                {metrics.duplicatePaymentsCount || 0} / {metrics.quarantinedAssetsCount || 0}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 text-xs">
            <div>
              <p className="font-bold text-slate-900">صف‌های پس‌زمینه BullMQ / Redis</p>
              <p className="mt-1 text-slate-500">
                وضعیت اتصال: {queuesStatus?.configured ? `متصل · ${queuesStatus.workersRunning} Worker فعال` : 'REDIS_URL تنظیم نشده است'}
              </p>
            </div>
            <button
              type="button"
              onClick={runExpireOrdersJob}
              className="rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800"
            >
              اجرای پاکسازی سفارش‌های منقضی‌شده و آزادسازی کلیدها
            </button>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">مدیریت کاربران و نقش‌های دسترسی (RBAC)</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pl-4">نام</th>
                  <th className="py-2 pl-4">ایمیل</th>
                  <th className="py-2 pl-4">تأیید ایمیل</th>
                  <th className="py-2 pl-4">نقش فعلی</th>
                  <th className="py-2">تغییر نقش</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 pl-4 font-medium text-slate-900">{u.fullName}</td>
                    <td className="py-2.5 pl-4 font-mono-num text-slate-600">{u.email}</td>
                    <td className="py-2.5 pl-4 text-slate-600">{u.emailVerified ? 'تأییدشده' : 'تأییدنشده'}</td>
                    <td className="py-2.5 pl-4 font-mono-num text-slate-800">{u.roleCode}</td>
                    <td className="py-2.5">
                      <select
                        value={u.roleCode}
                        onChange={(e) => updateUserRole(u.id, e.target.value as RoleCode, u.isActive)}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                      >
                        {ROLE_CODES.map((rc) => (
                          <option key={rc} value={rc}>{rc}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'sellers' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">بررسی، تأیید و تعلیق فروشندگان</h3>
          {sellers.length === 0 ? (
            <p className="text-xs text-slate-500">درخواستی ثبت نشده است.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {sellers.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">{s.shopName}</p>
                    <p className="text-slate-500">
                      {s.shopSlug} · وضعیت: {s.status} · احراز هویت: {s.kycStatus} · کمیسیون: {(s.commissionBps / 100).toFixed(1)}٪
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" onClick={() => reviewSeller(s.id, 'approve')} className="rounded bg-emerald-700 px-2.5 py-1 text-white">تأیید</button>
                    <button type="button" onClick={() => reviewSeller(s.id, 'suspend')} className="rounded border border-amber-300 px-2.5 py-1 text-amber-800">تعلیق</button>
                    <button type="button" onClick={() => reviewSeller(s.id, 'reject')} className="rounded border border-red-200 px-2.5 py-1 text-red-700">رد</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'catalog' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900">بررسی و تأیید محصولات</h3>
            <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {products.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">{p.title}</p>
                    <p className="font-mono-num text-slate-500">{formatUSD(p.priceIrr)} · {p.status}</p>
                  </div>
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => reviewProduct(p.id, 'approved')} className="rounded bg-slate-900 px-2.5 py-1 text-white">تأیید</button>
                    <button type="button" onClick={() => reviewProduct(p.id, 'rejected')} className="rounded border border-slate-300 px-2.5 py-1 text-slate-700">رد</button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="space-y-6">
            <form onSubmit={createCategory} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">ایجاد دسته‌بندی درختی</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input type="text" required value={catNameFa} onChange={(e) => setCatNameFa(e.target.value)} placeholder="نام فارسی دسته" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input type="text" required value={catSlug} onChange={(e) => setCatSlug(e.target.value)} placeholder="category-slug" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <select value={catParentId} onChange={(e) => setCatParentId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
                  <option value="">دسته ریشه</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.nameFa}</option>
                  ))}
                </select>
              </div>
              <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white">ایجاد دسته‌بندی</button>
            </form>

            <form onSubmit={addCategoryAttribute} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-slate-900">افزودن ویژگی پویا به دسته‌بندی</h3>
              <div className="grid grid-cols-2 gap-3">
                <select required value={attrCatId} onChange={(e) => setAttrCatId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">انتخاب دسته</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.nameFa}</option>)}
                </select>
                <select value={attrType} onChange={(e) => setAttrType(e.target.value as typeof attrType)} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="text">متنی</option>
                  <option value="number">عددی</option>
                  <option value="boolean">بولین</option>
                  <option value="url">لینک</option>
                </select>
                <input type="text" required value={attrKey} onChange={(e) => setAttrKey(e.target.value)} placeholder="attribute_key" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2" />
                <input type="text" required value={attrLabelFa} onChange={(e) => setAttrLabelFa(e.target.value)} placeholder="برچسب فارسی" className="rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={attrRequired} onChange={(e) => setAttrRequired(e.target.checked)} />
                  <span>اجباری</span>
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={attrFilterable} onChange={(e) => setAttrFilterable(e.target.checked)} />
                  <span>قابل فیلتر</span>
                </label>
              </div>
              <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 font-medium text-white">افزودن ویژگی</button>
            </form>
          </div>
        </div>
      )}

      {tab === 'orders' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">اختلافات خریداران ({disputes.length})</h3>
              {disputes.length === 0 ? (
                <p className="text-xs text-slate-500">اختلافی ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {disputes.map((d) => (
                    <div key={d.id} className="py-3 space-y-2">
                      <p className="font-semibold text-slate-900">سفارش #{d.orderId} · آیتم #{d.orderItemId} · {d.status}</p>
                      <p className="text-slate-600">{d.reason}</p>
                      {d.status === 'open' && (
                        <div className="flex gap-2">
                          <button type="button" onClick={() => resolveDispute(d.id, 'release_to_seller')} className="rounded bg-slate-900 px-2.5 py-1 text-white">تأیید به نفع فروشنده</button>
                          <button type="button" onClick={() => resolveDispute(d.id, 'refund_to_buyer')} className="rounded border border-red-200 px-2.5 py-1 text-red-700">رأی به نفع خریدار</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">درخواست‌های بازپرداخت ({refunds.length})</h3>
              {refunds.length === 0 ? (
                <p className="text-xs text-slate-500">درخواست بازپرداختی ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {refunds.map((r) => (
                    <div key={r.id} className="py-3 space-y-2">
                      <p className="font-semibold text-slate-900">
                        سفارش #{r.orderId} · {r.refundType === 'partial_item' ? 'جزئی' : 'کامل'} · {formatUSD(r.amountIrr)} · {r.status}
                      </p>
                      <p className="text-slate-600">{r.reason}</p>
                      {r.status === 'pending' && (
                        <div className="flex gap-2">
                          <button type="button" onClick={() => reviewRefund(r.id, 'approve')} className="rounded bg-emerald-700 px-2.5 py-1 text-white">تأیید و ثبت در دفتر کل</button>
                          <button type="button" onClick={() => reviewRefund(r.id, 'reject')} className="rounded border border-red-200 px-2.5 py-1 text-red-700">رد</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {tab === 'finance' && (
        <div className="space-y-6">
          {session?.permissions.includes("admin:ledger_read") && <ManualFxRatePanel canManage={session.permissions.includes("admin:fx_rates_manage")} />}
          {ledgerReport && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">گزارش تطبیق دفتر کل مالی</h3>
                  <p className="text-xs text-slate-500">
                    وضعیت تراز: {ledgerReport.healthy ? 'کاملاً متوازن (بدون مغایرت)' : `${ledgerReport.discrepancies.length} مغایرت شناسایی شد`} · فروش تأییدشده: {formatUSD(ledgerReport.orderTotals.grossVerifiedIrr)}
                  </p>
                </div>
                <a
                  href="/api/v1/ledger/export.csv"
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  خروجی CSV دفتر کل
                </a>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 pl-4">حساب</th>
                      <th className="py-2 pl-4">بستانکار</th>
                      <th className="py-2 pl-4">بدهکار</th>
                      <th className="py-2 pl-4">مانده محاسبه‌شده</th>
                      <th className="py-2">تراز</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono-num">
                    {ledgerReport.accounts.map((acc) => (
                      <tr key={acc.label}>
                        <td className="py-2 pl-4 text-slate-900">{acc.label}</td>
                        <td className="py-2 pl-4 text-slate-700">{formatUSD(acc.creditsIrr)}</td>
                        <td className="py-2 pl-4 text-slate-700">{formatUSD(acc.debitsIrr)}</td>
                        <td className="py-2 pl-4 font-bold text-slate-900">{formatUSD(acc.computedBalanceIrr)}</td>
                        <td className="py-2">{acc.balanced ? 'سالم' : 'مغایرت'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">دفاتر مالی مستقل فروشندگان</h3>
              <p className="mt-1 text-xs text-slate-500">USD و USDT جداگانه نمایش داده می‌شوند؛ درآمد خالص فقط مبلغ تسویه‌شده است.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-right text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pl-3">فروشنده</th>
                    <th className="py-2 pl-3">ارز</th>
                    <th className="py-2 pl-3">مجموع ورود</th>
                    <th className="py-2 pl-3">مجموع خروج</th>
                    <th className="py-2 pl-3">مانده دفتر</th>
                    <th className="py-2 pl-3">در انتظار تسویه</th>
                    <th className="py-2">درآمد خالص تسویه‌شده</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono-num">
                  {sellerBooks.map((book) => (
                    <tr key={book.bookId}>
                      <td className="py-2 pl-3 font-sans font-medium text-slate-900">{book.shopName} · #{book.sellerId}</td>
                      <td className="py-2 pl-3">{book.currencyCode}</td>
                      <td className="py-2 pl-3">{formatFinancialMinor(book.totalInMinor, book.currencyCode)}</td>
                      <td className="py-2 pl-3">{formatFinancialMinor(book.totalOutMinor, book.currencyCode)}</td>
                      <td className="py-2 pl-3 font-bold">{formatFinancialMinor(book.bookBalanceMinor, book.currencyCode)}</td>
                      <td className="py-2 pl-3">{formatFinancialMinor(book.pendingSettlementMinor, book.currencyCode)}</td>
                      <td className="py-2 font-bold">{formatFinancialMinor(book.settledIncomeMinor, book.currencyCode)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {sellerBooks.length === 0 && <p className="py-4 text-xs text-slate-500">هنوز دفتر مالی فروشنده‌ای ثبت نشده است.</p>}
            </div>
          </section>
          <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-6 text-amber-800">
            تسویه بانکی قدیمی مبتنی بر IRR غیرفعال است. هیچ درخواست تسویه قدیمی از این پنل نباید تأیید شود؛ تسویه USD/USDT پس از تکمیل مسیر پرداخت و ثبت اسناد قطعی فعال خواهد شد.
          </section>

          {canReconcilePayments && (
            <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">تطبیق و بازیابی پرداخت‌ها</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    بررسی مجدد تراکنش‌های معلق از طریق درگاه ثبت‌شده؛ نتیجه نامشخص به‌معنای شکست پرداخت نیست.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={reconciliationLoading}
                  onClick={loadPaymentReconciliation}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 disabled:opacity-50"
                >
                  {reconciliationLoading ? 'در حال دریافت…' : 'به‌روزرسانی فهرست'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-slate-800">تراکنش‌های معلق (بیش از ۱۵ دقیقه)</h4>
                    <span className="font-mono-num text-xs text-amber-800">{stalePayments.length} مورد</span>
                  </div>
                  {stalePayments.length === 0 ? (
                    <p className="rounded-lg bg-slate-50 p-4 text-xs text-slate-500">تراکنش معلق قدیمی وجود ندارد.</p>
                  ) : (
                    <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
                      {stalePayments.map((payment) => (
                        <div key={payment.id} className="space-y-2 p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">سفارش {payment.orderNumber}</span>
                            <span className="text-amber-700">در انتظار تأیید</span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-slate-600">
                            <span>شناسه تراکنش: {payment.id}</span>
                            <span>درگاه: {payment.provider}</span>
                            <span>{formatUSD(payment.amountIrr)}</span>
                            <span>ثبت: {new Date(payment.createdAt).toLocaleString('fa-IR')}</span>
                          </div>
                          <button
                            type="button"
                            disabled={reconciliationBusyId !== null}
                            onClick={() => verifyStalePayment(payment.id)}
                            className="rounded-lg bg-slate-900 px-3 py-2 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {reconciliationBusyId === payment.id ? 'در حال استعلام از درگاه…' : 'استعلام مجدد و تطبیق'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-slate-800">پرداخت‌های موفق تکراری / نیازمند بررسی دستی</h4>
                    <span className="font-mono-num text-xs text-rose-800">{duplicatePayments.length} مورد</span>
                  </div>
                  {duplicatePayments.length === 0 ? (
                    <p className="rounded-lg bg-slate-50 p-4 text-xs text-slate-500">موردی برای بررسی دستی ثبت نشده است.</p>
                  ) : (
                    <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
                      {duplicatePayments.map((payment) => {
                        const reviewStatus = payment.manualReviewStatus || 'pending';
                        const isClosed = reviewStatus === 'resolved' || reviewStatus === 'closed_no_refund';
                        return (
                          <div key={payment.id} className="space-y-2 p-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900">سفارش {payment.orderNumber}</span>
                              <span className="font-semibold text-rose-700">
                                {reviewStatus === 'pending'
                                  ? 'در انتظار بررسی'
                                  : reviewStatus === 'in_review'
                                    ? 'در حال بررسی'
                                    : reviewStatus === 'resolved'
                                      ? 'بسته‌شده (حل‌شده)'
                                      : 'بسته‌شده (بدون بازپرداخت)'}
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-slate-600">
                              <span>شناسه تراکنش: {payment.id}</span>
                              <span>درگاه: {payment.provider}</span>
                              <span>{formatUSD(payment.amountIrr)}</span>
                              <span>مرجع: {payment.referenceId || 'ثبت نشده'}</span>
                              <span>وضعیت سفارش: {payment.orderStatus}</span>
                              <span>وضعیت پرداخت: {payment.orderPaymentStatus}</span>
                            </div>
                            {payment.manualReviewNote && (
                              <p className="rounded bg-slate-50 p-2 text-[11px] text-slate-700">
                                یادداشت بررسی: {payment.manualReviewNote}
                              </p>
                            )}
                            {!isClosed && (
                              <div className="space-y-2 border-t border-slate-100 pt-2">
                                <input
                                  type="text"
                                  value={duplicateNoteMap[payment.id] || ''}
                                  onChange={(e) =>
                                    setDuplicateNoteMap((prev) => ({ ...prev, [payment.id]: e.target.value }))
                                  }
                                  placeholder="توضیح بررسی دستی (حداقل ۵ کاراکتر)..."
                                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    disabled={duplicateBusyId !== null}
                                    onClick={() => reviewDuplicatePayment(payment.id, 'in_review')}
                                    className="rounded border border-amber-300 px-2.5 py-1 text-amber-800 disabled:opacity-50"
                                  >
                                    در حال بررسی
                                  </button>
                                  <button
                                    type="button"
                                    disabled={duplicateBusyId !== null}
                                    onClick={() => reviewDuplicatePayment(payment.id, 'resolved')}
                                    className="rounded bg-emerald-700 px-2.5 py-1 text-white disabled:opacity-50"
                                  >
                                    بستن (حل‌شده)
                                  </button>
                                  <button
                                    type="button"
                                    disabled={duplicateBusyId !== null}
                                    onClick={() => reviewDuplicatePayment(payment.id, 'closed_no_refund')}
                                    className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 disabled:opacity-50"
                                  >
                                    بستن بدون بازپرداخت
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <p className="text-[11px] leading-5 text-slate-500">
                    بستن پرونده صرفاً ثبت وضعیت بررسی دستی است؛ بازپرداخت خودکار انجام نمی‌شود.
                  </p>
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {tab === 'reviews' && canModerateReviews && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">صف بررسی دیدگاه‌های خریداران</h3>
              <p className="mt-1 text-xs text-slate-500">فقط دیدگاه‌های خریدهای پرداخت‌شده و تحویل‌گرفته‌شده در این صف قرار می‌گیرند.</p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700">{reviewQueue.length.toLocaleString('fa-IR')} در انتظار</span>
          </div>
          {reviewQueue.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">دیدگاه در انتظار بررسی وجود ندارد.</div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {reviewQueue.map((review) => (
                <article key={review.id} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">{review.productTitle}</h4>
                      <p className="mt-1 text-[11px] text-slate-500">{review.buyerName} · {review.buyerEmail}</p>
                    </div>
                    <span className="shrink-0 rounded-md bg-amber-50 px-2 py-1 text-xs font-bold text-amber-800">{review.rating.toLocaleString('fa-IR')} از ۵</span>
                  </div>
                  {review.title && <p className="text-xs font-semibold text-slate-800">{review.title}</p>}
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{review.body}</p>
                  <p className="text-[10px] text-slate-400">{new Date(review.createdAt).toLocaleString('fa-IR')}</p>
                  <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                    <button type="button" onClick={() => moderateReview(review.id, 'approved')} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800">تأیید و انتشار</button>
                    <button type="button" onClick={() => moderateReview(review.id, 'rejected')} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">رد دیدگاه</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'security' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">فایل‌های دیجیتال و وضعیت اسکن بدافزار</h3>
            {assets.length === 0 ? (
              <p className="text-xs text-slate-500">فایلی بارگذاری نشده است.</p>
            ) : (
              <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto text-xs">
                {assets.map((a) => (
                  <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-semibold text-slate-900">{a.originalFilename} (محصول #{a.productId})</p>
                      <p className="text-slate-500">
                        اسکن: {a.scanStatus} {a.scanEngine ? `· ${a.scanEngine}` : ''}
                      </p>
                    </div>
                    <button type="button" onClick={() => rescanAsset(a.id)} className="rounded border border-slate-300 px-2.5 py-1 text-slate-800 hover:bg-slate-50">
                      اسکن مجدد
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">رویدادهای امنیتی و مدیریتی (Audit Log)</h3>
            <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {auditLogs.slice(0, 40).map((log) => (
                <div key={log.id} className="flex items-center justify-between py-2 text-xs">
                  <span className="font-mono-num text-slate-800">{log.action}</span>
                  <span className="font-mono-num text-slate-500">
                    {log.targetType} #{log.targetId}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
