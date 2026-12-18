import React, { useEffect, useState } from 'react';
import {
  DELIVERY_TYPE_LABELS_FA,
  PRODUCT_TYPE_LABELS_FA,
  type DeliveryType,
  type ProductType,
} from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, formatToman, type AuthSessionState } from '../lib/api.ts';
import type { CategoryDto } from './StorefrontView.tsx';

interface SellerDto {
  id: number;
  shopName: string;
  shopSlug: string;
  description: string;
  shebaNumber: string;
  supportPhone: string;
  kycStatus: string;
  status: string;
  commissionBps: number;
}

export function SellerPortalView({
  session,
  onRequireAuth,
}: {
  session: AuthSessionState | null;
  onRequireAuth: () => void;
}) {
  const [seller, setSeller] = useState<SellerDto | null>(null);
  const [balanceIrr, setBalanceIrr] = useState(0);
  const [myProducts, setMyProducts] = useState<Array<{ id: number; title: string; slug: string; priceIrr: number; status: string }>>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Seller Application Form
  const [shopName, setShopName] = useState('');
  const [shopSlug, setShopSlug] = useState('');
  const [description, setDescription] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [shebaNumber, setShebaNumber] = useState('');
  const [supportPhone, setSupportPhone] = useState('');

  // New Product Form
  const [categoryId, setCategoryId] = useState<number>(0);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [summary, setSummary] = useState('');
  const [productDesc, setProductDesc] = useState('');
  const [productType, setProductType] = useState<ProductType>('software');
  const [deliveryType, setDeliveryType] = useState<DeliveryType>('auto_file');
  const [priceIrr, setPriceIrr] = useState('1500000');
  const [dynAttrs, setDynAttrs] = useState<Record<string, unknown>>({});

  // Payout form
  const [payoutAmount, setPayoutAmount] = useState('500000');

  const loadData = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [shopRes, catRes, prodRes] = await Promise.all([
        apiRequest<{ seller: SellerDto | null; availableBalanceIrr?: number }>('/sellers/me/shop'),
        apiRequest<{ categories: CategoryDto[] }>('/categories'),
        apiRequest<{ products: Array<{ id: number; title: string; slug: string; priceIrr: number; status: string }> }>('/products/mine'),
      ]);
      setSeller(shopRes.seller);
      setBalanceIrr(shopRes.availableBalanceIrr || 0);
      setCategories(catRes.categories);
      if (catRes.categories.length > 0 && categoryId === 0) {
        setCategoryId(catRes.categories[0].id);
      }
      setMyProducts(prodRes.products);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بارگذاری پنل فروشنده.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [session]);

  if (!session) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3">
        <p className="text-sm text-slate-600">برای ثبت درخواست فروشندگی یا مدیریت محصولات وارد شوید.</p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white"
        >
          ورود به حساب کاربری
        </button>
      </div>
    );
  }

  const selectedCat = categories.find((c) => c.id === categoryId) || null;

  const handleApplySeller = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/sellers/apply', {
        method: 'POST',
        body: JSON.stringify({
          shopName,
          shopSlug,
          description,
          nationalId,
          shebaNumber,
          supportPhone,
        }),
      });
      setNotice('درخواست فروشندگی و احراز هویت با موفقیت ثبت شد و در انتظار بررسی مدیر است.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'ثبت درخواست ناموفق بود.');
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/products', {
        method: 'POST',
        body: JSON.stringify({
          categoryId,
          title,
          slug,
          summary,
          description: productDesc,
          productType,
          deliveryType,
          priceIrr: Number(priceIrr),
          attributes: dynAttrs,
          submitForReview: true,
        }),
      });
      setNotice('محصول ثبت شد و به صف بررسی مدیر ارسال گردید.');
      setTitle('');
      setSlug('');
      setSummary('');
      setProductDesc('');
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError && err.details?.length) {
        setError(err.details.map((d) => d.message).join(' | '));
      } else {
        setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت محصول.');
      }
    }
  };

  const handleRequestPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/ledger/payouts', {
        method: 'POST',
        body: JSON.stringify({
          amountIrr: Number(payoutAmount),
          idempotencyKey: `payout_${Date.now()}`,
        }),
      });
      setNotice('درخواست تسویه ثبت و مبلغ در دفتر کل مسدود شد.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت درخواست تسویه.');
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">پنل فروشندگان و بازار چندفروشندگی</h2>
          <p className="text-xs text-slate-500">مدیریت فروشگاه، محصولات دیجیتال با ویژگی پویا، درآمد و تسویه</p>
        </div>
        {seller && (
          <div className="text-left">
            <p className="text-xs text-slate-500">موجودی قابل تسویه</p>
            <p className="font-mono-num text-base font-bold text-slate-900">{formatToman(balanceIrr)}</p>
          </div>
        )}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      {loading && !seller ? (
        <p className="text-sm text-slate-500">در حال بارگذاری...</p>
      ) : !seller ? (
        <form onSubmit={handleApplySeller} className="max-w-xl rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h3 className="text-base font-bold text-slate-900">درخواست تبدیل حساب به فروشنده</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={shopName}
              onChange={(e) => setShopName(e.target.value)}
              placeholder="نام فروشگاه"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={shopSlug}
              onChange={(e) => setShopSlug(e.target.value)}
              placeholder="shop-slug"
              dir="ltr"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={nationalId}
              onChange={(e) => setNationalId(e.target.value)}
              placeholder="کد ملی ۱۰ رقمی"
              dir="ltr"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={supportPhone}
              onChange={(e) => setSupportPhone(e.target.value)}
              placeholder="09123456789"
              dir="ltr"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <input
            type="text"
            required
            value={shebaNumber}
            onChange={(e) => setShebaNumber(e.target.value)}
            placeholder="شماره شبا (IR...۲۴ رقم)"
            dir="ltr"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <textarea
            required
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="توضیحات فروشگاه و نوع محصولات دیجیتال"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            ارسال درخواست فروشندگی
          </button>
        </form>
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900">{seller.shopName}</h3>
                <span className="font-mono-num text-xs text-slate-600">
                  وضعیت: {seller.status} · احراز هویت: {seller.kycStatus}
                </span>
              </div>
              <p className="text-xs text-slate-600">
                کارمزد پلتفرم: {(seller.commissionBps / 100).toFixed(1)}٪ · شبا: {seller.shebaNumber}
              </p>
            </div>

            {seller.status === 'approved' && (
              <form onSubmit={handleCreateProduct} className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
                <h3 className="text-base font-bold text-slate-900">ثبت محصول دیجیتال جدید</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <select
                    value={categoryId}
                    onChange={(e) => {
                      setCategoryId(Number(e.target.value));
                      setDynAttrs({});
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nameFa}
                      </option>
                    ))}
                  </select>
                  <select
                    value={productType}
                    onChange={(e) => setProductType(e.target.value as ProductType)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {Object.entries(PRODUCT_TYPE_LABELS_FA).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <select
                    value={deliveryType}
                    onChange={(e) => setDeliveryType(e.target.value as DeliveryType)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {Object.entries(DELIVERY_TYPE_LABELS_FA).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    required
                    min={10000}
                    value={priceIrr}
                    onChange={(e) => setPriceIrr(e.target.value)}
                    placeholder="قیمت به ریال"
                    dir="ltr"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="عنوان محصول"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="product-slug"
                    dir="ltr"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <input
                  type="text"
                  required
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="خلاصه کوتاه محصول (حداقل ۱۰ کاراکتر)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <textarea
                  required
                  rows={3}
                  value={productDesc}
                  onChange={(e) => setProductDesc(e.target.value)}
                  placeholder="توضیحات کامل محصول (حداقل ۲۰ کاراکتر)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />

                {selectedCat && selectedCat.attributes.length > 0 && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                    <p className="text-xs font-semibold text-slate-800">
                      ویژگی‌های اختصاصی دسته «{selectedCat.nameFa}»
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {selectedCat.attributes.map((attr) => (
                        <div key={attr.id} className="space-y-1">
                          <label className="block text-xs text-slate-700">
                            {attr.labelFa} {attr.isRequired ? '*' : ''}
                          </label>
                          {attr.fieldType === 'select' && attr.options ? (
                            <select
                              required={attr.isRequired}
                              value={String(dynAttrs[attr.key] || '')}
                              onChange={(e) =>
                                setDynAttrs((prev) => ({ ...prev, [attr.key]: e.target.value }))
                              }
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            >
                              <option value="">انتخاب کنید</option>
                              {attr.options.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : attr.fieldType === 'boolean' ? (
                            <input
                              type="checkbox"
                              checked={Boolean(dynAttrs[attr.key])}
                              onChange={(e) =>
                                setDynAttrs((prev) => ({ ...prev, [attr.key]: e.target.checked }))
                              }
                            />
                          ) : (
                            <input
                              type={attr.fieldType === 'number' ? 'number' : 'text'}
                              required={attr.isRequired}
                              value={String(dynAttrs[attr.key] || '')}
                              onChange={(e) =>
                                setDynAttrs((prev) => ({
                                  ...prev,
                                  [attr.key]:
                                    attr.fieldType === 'number'
                                      ? Number(e.target.value)
                                      : e.target.value,
                                }))
                              }
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
                >
                  ثبت محصول و ارسال برای بررسی
                </button>
              </form>
            )}
          </div>

          <div className="space-y-6 lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">محصولات ثبت‌شده شما</h3>
              {myProducts.length === 0 ? (
                <p className="text-xs text-slate-500">هنوز محصولی ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {myProducts.map((p) => (
                    <div key={p.id} className="flex items-center justify-between py-2.5 text-xs">
                      <span className="font-medium text-slate-900">{p.title}</span>
                      <span className="font-mono-num text-slate-600">
                        {formatToman(p.priceIrr)} · {p.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {seller.status === 'approved' && (
              <form onSubmit={handleRequestPayout} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">درخواست تسویه حساب</h3>
                <input
                  type="number"
                  min={500000}
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  dir="ltr"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button
                  type="submit"
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 py-2 text-xs font-medium text-slate-900 hover:bg-slate-100"
                >
                  ثبت درخواست تسویه به شبا
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
