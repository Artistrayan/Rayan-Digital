import React, { useEffect, useState } from 'react';
import { apiRequest, ApiClientError, formatToman, type AuthSessionState } from '../lib/api.ts';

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

  // Create Category form
  const [catNameFa, setCatNameFa] = useState('');
  const [catSlug, setCatSlug] = useState('');

  const isAdmin = Boolean(session?.permissions.includes('admin:audit_read'));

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

  useEffect(() => {
    loadAdminData();
  }, [isAdmin]);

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
