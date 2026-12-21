import React, { useEffect, useState } from 'react';
import { apiRequest, ApiClientError, formatToman, type AuthSessionState } from '../lib/api.ts';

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
  manualReviewStatus: string;
  manualReviewNote: string | null;
  manualReviewedAt: string | null;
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
}

export function AdminPortalView({ session }: { session: AuthSessionState | null }) {
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [sellers, setSellers] = useState<Array<{ id: number; shopName: string; shopSlug: string; status: string; kycStatus: string }>>([]);
  const [products, setProducts] = useState<Array<{ id: number; title: string; status: string; priceIrr: number }>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<{ id: number; action: string; targetType: string; targetId: string; createdAt: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stalePayments, setStalePayments] = useState<ReconciliationTransaction[]>([]);
  const [duplicatePayments, setDuplicatePayments] = useState<DuplicatePaymentTransaction[]>([]);
  const [reconciliationBusyId, setReconciliationBusyId] = useState<number | null>(null);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [duplicateReviewNotes, setDuplicateReviewNotes] = useState<Record<number, string>>({});


  // Create Category form
  const [catNameFa, setCatNameFa] = useState('');
  const [catSlug, setCatSlug] = useState('');

  const isAdmin = Boolean(session?.permissions.includes('admin:audit_read'));
  const canReconcilePayments = Boolean(session?.permissions.includes('admin:payments_reconcile'));

  const loadAdminData = async () => {
    if (!isAdmin) return;
    try {
      const [ov, sel, prod, logs] = await Promise.all([
        apiRequest<{ metrics: OverviewMetrics }>('/admin/overview'),
        apiRequest<{ sellers: Array<{ id: number; shopName: string; shopSlug: string; status: string; kycStatus: string }> }>('/sellers/admin/list'),
        apiRequest<{ products: Array<{ id: number; title: string; status: string; priceIrr: number }> }>('/products?includeAllStatuses=true'),
        apiRequest<{ logs: Array<{ id: number; action: string; targetType: string; targetId: string; createdAt: string }> }>('/admin/audit-logs'),
      ]);
      setMetrics(ov.metrics);
      setSellers(sel.sellers);
      setProducts(prod.products);
      setAuditLogs(logs.logs);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت اطلاعات مدیریت.');
    }
  };

  const loadPaymentReconciliation = async () => {
    if (!canReconcilePayments) return;
    setReconciliationLoading(true);
    try {
      const [pending, duplicates] = await Promise.all([
        apiRequest<{ transactions: ReconciliationTransaction[]; staleMinutes: number }>(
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

  const reviewDuplicatePayment = async (
    id: number,
    status: 'in_review' | 'refund_follow_up' | 'resolved' | 'closed_no_refund',
  ) => {
    const reviewNote = duplicateReviewNotes[id]?.trim() ?? '';
    if (reviewNote.length < 5) {
      setError('برای ثبت نتیجه بررسی، یادداشت حداقل ۵ کاراکتری وارد کنید.');
      return;
    }
    setError(null);
    setNotice(null);
    setReconciliationBusyId(id);
    try {
      await apiRequest(`/payments/duplicate-payments/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewNote }),
      });
      setNotice(`نتیجه بررسی پرداخت تکراری شماره ${id} ثبت شد.`);
      setDuplicateReviewNotes((current) => ({ ...current, [id]: '' }));
      await loadPaymentReconciliation();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت نتیجه بررسی پرداخت تکراری.');
    } finally {
      setReconciliationBusyId(null);
    }
  };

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

  useEffect(() => {
    loadAdminData();
  }, [isAdmin]);

  useEffect(() => {
    loadPaymentReconciliation();
  }, [canReconcilePayments]);

  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
        دسترسی به پنل مدیریت فقط برای نقش‌های مدیر و مدیر ارشد کل مجاز است.
      </div>
    );
  }

  const reviewSeller = async (id: number, action: 'approve' | 'reject' | 'suspend') => {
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
        body: JSON.stringify({ nameFa: catNameFa, slug: catSlug, isActive: true, sortOrder: 10 }),
      });
      setCatNameFa('');
      setCatSlug('');
      setNotice('دسته‌بندی جدید ایجاد شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ایجاد دسته‌بندی.');
    }
  };

  return (
    <div className="space-y-8">
      <h2 className="text-xl font-bold text-slate-900">پنل مدیریت و نظارت پلتفرم</h2>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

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
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs text-amber-800">{stalePayments.length}</span>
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
                        <span>{formatToman(payment.amountIrr)}</span>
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
                <span className="rounded-full bg-rose-50 px-2.5 py-1 text-xs text-rose-800">{duplicatePayments.length}</span>
              </div>
              {duplicatePayments.length === 0 ? (
                <p className="rounded-lg bg-slate-50 p-4 text-xs text-slate-500">موردی برای بررسی دستی ثبت نشده است.</p>
              ) : (
                <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
                  {duplicatePayments.map((payment) => (
                    <div key={payment.id} className="space-y-1 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">سفارش {payment.orderNumber}</span>
                        <span className="font-semibold text-rose-700">پرداخت تکراری</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-slate-600">
                        <span>شناسه تراکنش: {payment.id}</span>
                        <span>درگاه: {payment.provider}</span>
                        <span>{formatToman(payment.amountIrr)}</span>
                        <span>مرجع: {payment.referenceId || 'ثبت نشده'}</span>
                        <span>وضعیت سفارش: {payment.orderStatus}</span>
                        <span>وضعیت پرداخت: {payment.orderPaymentStatus}</span>
                        <span>وضعیت بررسی: {payment.manualReviewStatus}</span>
                        {payment.manualReviewedAt && (
                          <span>آخرین بررسی: {new Date(payment.manualReviewedAt).toLocaleString('fa-IR')}</span>
                        )}
                      </div>
                      {payment.manualReviewNote && (
                        <p className="rounded bg-slate-50 p-2 leading-5 text-slate-700">
                          یادداشت قبلی: {payment.manualReviewNote}
                        </p>
                      )}
                      {!['resolved', 'closed_no_refund'].includes(payment.manualReviewStatus) && (
                        <div className="space-y-2 border-t border-slate-100 pt-2">
                          <textarea
                            value={duplicateReviewNotes[payment.id] ?? ''}
                            onChange={(event) => setDuplicateReviewNotes((current) => ({
                              ...current,
                              [payment.id]: event.target.value,
                            }))}
                            rows={2}
                            maxLength={1000}
                            placeholder="یادداشت بررسی (حداقل ۵ کاراکتر)"
                            className="w-full rounded-lg border border-slate-300 p-2 text-xs"
                          />
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={reconciliationBusyId !== null}
                              onClick={() => reviewDuplicatePayment(payment.id, 'in_review')}
                              className="rounded border border-slate-300 px-2.5 py-1.5 text-xs disabled:opacity-50"
                            >
                              در حال بررسی
                            </button>
                            <button
                              type="button"
                              disabled={reconciliationBusyId !== null}
                              onClick={() => reviewDuplicatePayment(payment.id, 'refund_follow_up')}
                              className="rounded border border-amber-300 px-2.5 py-1.5 text-xs text-amber-800 disabled:opacity-50"
                            >
                              پیگیری بازپرداخت
                            </button>
                            <button
                              type="button"
                              disabled={reconciliationBusyId !== null}
                              onClick={() => reviewDuplicatePayment(payment.id, 'resolved')}
                              className="rounded bg-slate-900 px-2.5 py-1.5 text-xs text-white disabled:opacity-50"
                            >
                              بستن پرونده
                            </button>
                            <button
                              type="button"
                              disabled={reconciliationBusyId !== null}
                              onClick={() => reviewDuplicatePayment(payment.id, 'closed_no_refund')}
                              className="rounded border border-slate-300 px-2.5 py-1.5 text-xs disabled:opacity-50"
                            >
                              بستن بدون بازپرداخت
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[11px] leading-5 text-slate-500">
                ثبت پیگیری و نتیجه بررسی در سوابق ذخیره می‌شود؛ انتخاب «پیگیری بازپرداخت» به‌معنای اجرای انتقال وجه نیست.
              </p>
            </div>
          </div>
        </section>
      )}

      {metrics && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">کاربران ثبت‌شده</p>
            <p className="font-mono-num mt-1 text-2xl font-bold text-slate-900">{metrics.usersCount}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">فروشندگان / در انتظار</p>
            <p className="font-mono-num mt-1 text-2xl font-bold text-slate-900">
              {metrics.sellersCount} / {metrics.pendingSellersCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">محصولات / در انتظار</p>
            <p className="font-mono-num mt-1 text-2xl font-bold text-slate-900">
              {metrics.productsCount} / {metrics.pendingProductsCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">سفارش‌ها / اختلافات باز</p>
            <p className="font-mono-num mt-1 text-2xl font-bold text-slate-900">
              {metrics.ordersCount} / {metrics.openDisputesCount}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">بررسی فروشندگان</h3>
          {sellers.length === 0 ? (
            <p className="text-xs text-slate-500">درخواستی ثبت نشده است.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {sellers.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">{s.shopName}</p>
                    <p className="text-slate-500">{s.shopSlug} · {s.status}</p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => reviewSeller(s.id, 'approve')}
                      className="rounded bg-emerald-700 px-2.5 py-1 text-white"
                    >
                      تأیید
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewSeller(s.id, 'reject')}
                      className="rounded border border-red-200 px-2.5 py-1 text-red-700"
                    >
                      رد
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">بررسی و تأیید محصولات</h3>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {products.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <p className="font-semibold text-slate-900">{p.title}</p>
                  <p className="font-mono-num text-slate-500">
                    {formatToman(p.priceIrr)} · {p.status}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => reviewProduct(p.id, 'approved')}
                    className="rounded bg-slate-900 px-2.5 py-1 text-white"
                  >
                    تأیید
                  </button>
                  <button
                    type="button"
                    onClick={() => reviewProduct(p.id, 'rejected')}
                    className="rounded border border-slate-300 px-2.5 py-1 text-slate-700"
                  >
                    رد
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form onSubmit={createCategory} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">ایجاد دسته‌بندی پویا</h3>
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              required
              value={catNameFa}
              onChange={(e) => setCatNameFa(e.target.value)}
              placeholder="نام فارسی دسته"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={catSlug}
              onChange={(e) => setCatSlug(e.target.value)}
              placeholder="category-slug"
              dir="ltr"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white"
          >
            ایجاد دسته‌بندی
          </button>
        </form>

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">رویدادهای امنیتی و مدیریتی (Audit Log)</h3>
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
            {auditLogs.slice(0, 20).map((log) => (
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
    </div>
  );
}
