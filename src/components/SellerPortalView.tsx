import React, { useEffect, useState } from 'react';
import {
  DELIVERY_TYPE_LABELS_FA,
  PRODUCT_TYPE_LABELS_FA,
  type DeliveryType,
  type ProductType,
} from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, formatUSD, type AuthSessionState } from '../lib/api.ts';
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

interface SellerOrderItemRow {
  orderItem: {
    id: number;
    productTitleSnapshot: string;
    quantity: number;
    lineTotalIrr: number;
    sellerNetAmountIrr: number;
    deliveryTypeSnapshot: string;
    deliveryStatus: string;
  };
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
  orderCreatedAt: string;
}

interface SellerFinancialBookDto {
  id: number;
  currencyCode: 'USD' | 'USDT';
  totalInMinor: string;
  totalOutMinor: string;
  bookBalanceMinor: string;
  pendingSettlementMinor: string;
  settledIncomeMinor: string;
  updatedAt: string;
}

interface SellerReportDto {
  commissionBps: number;
  financialBooks: SellerFinancialBookDto[];
  recentFinancialEntries: Array<{
    id: number;
    currencyCode: 'USD' | 'USDT';
    entryType: string;
    direction: 'in' | 'out';
    amountMinor: string;
    description: string;
    journalId: number;
    createdAt: string;
  }>;
}

function formatBookAmount(minor: string, currency: 'USD' | 'USDT'): string {
  const digits = currency === 'USD' ? 2 : 6;
  const amount = BigInt(minor || '0');
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${whole}.${fraction} ${currency}`;
}

interface ProductInventoryDto {
  productId: number;
  licenseSummary: { available: number; reserved: number; allocated: number };
  assets: Array<{
    id: number;
    originalFilename: string;
    sizeBytes: number;
    scanStatus: string;
    scanEngine: string | null;
    scanSummary: string | null;
  }>;
}

type SellerTab = 'overview' | 'products' | 'orders';

export function SellerPortalView({
  session,
  onRequireAuth,
}: {
  session: AuthSessionState | null;
  onRequireAuth: () => void;
}) {
  const [tab, setTab] = useState<SellerTab>('overview');
  const [seller, setSeller] = useState<SellerDto | null>(null);
  const [report, setReport] = useState<SellerReportDto | null>(null);
  const [orders, setOrders] = useState<SellerOrderItemRow[]>([]);
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);
  const [myProducts, setMyProducts] = useState<
    Array<{ id: number; title: string; slug: string; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: string }>
  >([]);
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
  const [priceCurrencyCode, setPriceCurrencyCode] = useState<'IRR' | 'USD'>('USD');
  const [priceInput, setPriceInput] = useState('19.99');
  const [dynAttrs, setDynAttrs] = useState<Record<string, unknown>>({});

  // Product Inventory (License Keys + Private File Upload)
  const [selectedProdId, setSelectedProdId] = useState<number | null>(null);
  const [inventory, setInventory] = useState<ProductInventoryDto | null>(null);
  const [licenseKeysText, setLicenseKeysText] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);

  // Manual Fulfillment
  const [fulfillItemId, setFulfillItemId] = useState<number | null>(null);
  const [fulfillMessage, setFulfillMessage] = useState('');
  const [fulfillPayload, setFulfillPayload] = useState('');

  // Payout form
  const [payoutAmount, setPayoutAmount] = useState('10.00');

  const loadData = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [shopRes, catRes, prodRes] = await Promise.all([
        apiRequest<{ seller: SellerDto | null; orders?: SellerOrderItemRow[] }>('/sellers/me/shop'),
        apiRequest<{ categories: CategoryDto[] }>('/categories'),
        apiRequest<{
          products: Array<{ id: number; title: string; slug: string; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: string }>;
        }>('/products/mine'),
      ]);
      setSeller(shopRes.seller);
      setOrders(shopRes.orders || []);
      setCategories(catRes.categories);
      if (catRes.categories.length > 0 && categoryId === 0) {
        setCategoryId(catRes.categories[0].id);
      }
      setMyProducts(prodRes.products);

      if (shopRes.seller) {
        const repRes = await apiRequest<{ report: SellerReportDto }>('/sellers/me/report').catch(() => null);
        if (repRes) setReport(repRes.report);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بارگذاری پنل فروشنده.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [session]);

  const loadInventory = async (productId: number) => {
    setSelectedProdId(productId);
    setError(null);
    try {
      const data = await apiRequest<ProductInventoryDto>(`/products/${productId}/inventory`);
      setInventory(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت موجودی محصول.');
    }
  };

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
          priceCurrencyCode,
          priceAmountMinor: priceCurrencyCode === 'USD' ? Math.round(Number(priceInput) * 100) : Math.round(Number(priceInput)),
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

  const handleUploadLicenseKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProdId) return;
    setError(null);
    setNotice(null);
    const keys = licenseKeysText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (keys.length === 0) return;

    try {
      const res = await apiRequest<{ addedCount: number }>(`/products/${selectedProdId}/license-keys`, {
        method: 'POST',
        body: JSON.stringify({ keys }),
      });
      setLicenseKeysText('');
      setNotice(`${res.addedCount} کلید فعال‌سازی رمزنگاری‌شده اضافه شد.`);
      await loadInventory(selectedProdId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در افزودن کلید فعال‌سازی.');
    }
  };

  const handleAssetFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedProdId || !e.target.files?.[0]) return;
    const file = e.target.files[0];
    setUploadingFile(true);
    setError(null);
    setNotice(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const comma = raw.indexOf(',');
          resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
        };
        reader.onerror = () => reject(new Error('خواندن فایل ناموفق بود.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ asset: { scanStatus: string; originalFilename: string } }>(
        `/products/${selectedProdId}/assets`,
        {
          method: 'POST',
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: base64,
          }),
        },
      );
      setNotice(`فایل «${res.asset.originalFilename}» بارگذاری شد · وضعیت اسکن: ${res.asset.scanStatus}`);
      await loadInventory(selectedProdId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بارگذاری فایل.');
    } finally {
      setUploadingFile(false);
      e.target.value = '';
    }
  };

  const handleFulfillSubmit = async (e: React.FormEvent, itemId: number) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/orders/items/${itemId}/fulfill`, {
        method: 'POST',
        body: JSON.stringify({
          message: fulfillMessage,
          ...(fulfillPayload.trim() ? { deliveryPayload: fulfillPayload.trim() } : {}),
        }),
      });
      setFulfillItemId(null);
      setFulfillMessage('');
      setFulfillPayload('');
      setNotice('تحویل دستی با موفقیت ثبت شد و برای خریدار اعلان ارسال گردید.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت تحویل دستی.');
    }
  };

rt React, { useEffect, useState } from 'react';
import {
  DELIVERY_TYPE_LABELS_FA,
  PRODUCT_TYPE_LABELS_FA,
  type DeliveryType,
  type ProductType,
} from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, formatUSD, type AuthSessionState } from '../lib/api.ts';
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

interface SellerOrderItemRow {
  orderItem: {
    id: number;
    productTitleSnapshot: string;
    quantity: number;
    lineTotalIrr: number;
    sellerNetAmountIrr: number;
    deliveryTypeSnapshot: string;
    deliveryStatus: string;
  };
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
  orderCreatedAt: string;
}

interface SellerFinancialBookDto {
  id: number;
  currencyCode: 'USD' | 'USDT';
  totalInMinor: string;
  totalOutMinor: string;
  bookBalanceMinor: string;
  pendingSettlementMinor: string;
  settledIncomeMinor: string;
  updatedAt: string;
}

interface SellerReportDto {
  commissionBps: number;
  financialBooks: SellerFinancialBookDto[];
  recentFinancialEntries: Array<{
    id: number;
    currencyCode: 'USD' | 'USDT';
    entryType: string;
    direction: 'in' | 'out';
    amountMinor: string;
    description: string;
    journalId: number;
    createdAt: string;
  }>;
}

function formatBookAmount(minor: string, currency: 'USD' | 'USDT'): string {
  const digits = currency === 'USD' ? 2 : 6;
  const amount = BigInt(minor || '0');
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${whole}.${fraction} ${currency}`;
}

interface ProductInventoryDto {
  productId: number;
  licenseSummary: { available: number; reserved: number; allocated: number };
  assets: Array<{
    id: number;
    originalFilename: string;
    sizeBytes: number;
    scanStatus: string;
    scanEngine: string | null;
    scanSummary: string | null;
  }>;
}

type SellerTab = 'overview' | 'products' | 'orders';

export function SellerPortalView({
  session,
  onRequireAuth,
}: {
  session: AuthSessionState | null;
  onRequireAuth: () => void;
}) {
  const [tab, setTab] = useState<SellerTab>('overview');
  const [seller, setSeller] = useState<SellerDto | null>(null);
  const [report, setReport] = useState<SellerReportDto | null>(null);
  const [orders, setOrders] = useState<SellerOrderItemRow[]>([]);
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);
  const [myProducts, setMyProducts] = useState<
    Array<{ id: number; title: string; slug: string; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: string }>
  >([]);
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
  const [priceCurrencyCode, setPriceCurrencyCode] = useState<'IRR' | 'USD'>('USD');
  const [priceInput, setPriceInput] = useState('19.99');
  const [dynAttrs, setDynAttrs] = useState<Record<string, unknown>>({});

  // Product Inventory (License Keys + Private File Upload)
  const [selectedProdId, setSelectedProdId] = useState<number | null>(null);
  const [inventory, setInventory] = useState<ProductInventoryDto | null>(null);
  const [licenseKeysText, setLicenseKeysText] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);

  // Manual Fulfillment
  const [fulfillItemId, setFulfillItemId] = useState<number | null>(null);
  const [fulfillMessage, setFulfillMessage] = useState('');
  const [fulfillPayload, setFulfillPayload] = useState('');

  // Payout form
  const [payoutAmount, setPayoutAmount] = useState('10.00');

  const loadData = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [shopRes, catRes, prodRes] = await Promise.all([
        apiRequest<{ seller: SellerDto | null; orders?: SellerOrderItemRow[] }>('/sellers/me/shop'),
        apiRequest<{ categories: CategoryDto[] }>('/categories'),
        apiRequest<{
          products: Array<{ id: number; title: string; slug: string; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: string }>;
        }>('/products/mine'),
      ]);
      setSeller(shopRes.seller);
      setOrders(shopRes.orders || []);
      setCategories(catRes.categories);
      if (catRes.categories.length > 0 && categoryId === 0) {
        setCategoryId(catRes.categories[0].id);
      }
      setMyProducts(prodRes.products);

      if (shopRes.seller) {
        const repRes = await apiRequest<{ report: SellerReportDto }>('/sellers/me/report').catch(() => null);
        if (repRes) setReport(repRes.report);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بارگذاری پنل فروشنده.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [session]);

  const loadInventory = async (productId: number) => {
    setSelectedProdId(productId);
    setError(null);
    try {
      const data = await apiRequest<ProductInventoryDto>(`/products/${productId}/inventory`);
      setInventory(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت موجودی محصول.');
    }
  };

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
          priceCurrencyCode,
          priceAmountMinor: priceCurrencyCode === 'USD' ? Math.round(Number(priceInput) * 100) : Math.round(Number(priceInput)),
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

  const handleUploadLicenseKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProdId) return;
    setError(null);
    setNotice(null);
    const keys = licenseKeysText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (keys.length === 0) return;

    try {
      const res = await apiRequest<{ addedCount: number }>(`/products/${selectedProdId}/license-keys`, {
        method: 'POST',
        body: JSON.stringify({ keys }),
      });
      setLicenseKeysText('');
      setNotice(`${res.addedCount} کلید فعال‌سازی رمزنگاری‌شده اضافه شد.`);
      await loadInventory(selectedProdId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در افزودن کلید فعال‌سازی.');
    }
  };

  const handleAssetFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedProdId || !e.target.files?.[0]) return;
    const file = e.target.files[0];
    setUploadingFile(true);
    setError(null);
    setNotice(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const comma = raw.indexOf(',');
          resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
        };
        reader.onerror = () => reject(new Error('خواندن فایل ناموفق بود.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ asset: { scanStatus: string; originalFilename: string } }>(
        `/products/${selectedProdId}/assets`,
        {
          method: 'POST',
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: base64,
          }),
        },
      );
      setNotice(`فایل «${res.asset.originalFilename}» بارگذاری شد · وضعیت اسکن: ${res.asset.scanStatus}`);
      await loadInventory(selectedProdId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در بارگذاری فایل.');
    } finally {
      setUploadingFile(false);
      e.target.value = '';
    }
  };

  const handleFulfillSubmit = async (e: React.FormEvent, itemId: number) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/orders/items/${itemId}/fulfill`, {
        method: 'POST',
        body: JSON.stringify({
          message: fulfillMessage,
          ...(fulfillPayload.trim() ? { deliveryPayload: fulfillPayload.trim() } : {}),
        }),
      });
      setFulfillItemId(null);
      setFulfillMessage('');
      setFulfillPayload('');
      setNotice('تحویل دستی با موفقیت ثبت شد و برای خریدار اعلان ارسال گردید.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت تحویل دستی.');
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
          amountIrr: Math.round(Number(payoutAmount) * 100),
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
          <p className="text-xs text-slate-500">مدیریت فروشگاه، محصولات دیجیتال، موجودی فایل/لایسنس، تحویل سفارش‌ها و تسویه</p>
        </div>
        {seller && <p className="text-xs text-slate-500">دفترهای مالی USD و USDT به‌صورت مستقل گزارش می‌شوند.</p>}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      {loading && !seller ? (
        <p className="text-sm text-slate-500">در حال بارگذاری...</p>
      ) : !seller ? (
        <form onSubmit={handleApplySeller} className="max-w-xl rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h3 className="text-base font-bold text-slate-900">درخواست تبدیل حساب به فروشنده</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input type="text" required value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder="نام فروشگاه" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" required value={shopSlug} onChange={(e) => setShopSlug(e.target.value)} placeholder="shop-slug" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" required value={nationalId} onChange={(e) => setNationalId(e.target.value)} placeholder="کد ملی ۱۰ رقمی" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" required value={supportPhone} onChange={(e) => setSupportPhone(e.target.value)} placeholder="09123456789" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <input type="text" required value={shebaNumber} onChange={(e) => setShebaNumber(e.target.value)} placeholder="شماره شبا (IR...۲۴ رقم)" dir="ltr" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <textarea required rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="توضیحات فروشگاه و نوع محصولات دیجیتال" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <button type="submit" className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800">
            ارسال درخواست فروشندگی
          </button>
        </form>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center gap-6 border-b border-slate-200 text-sm font-medium text-slate-600">
            <button type="button" onClick={() => setTab('overview')} className={`border-b-2 pb-3 ${tab === 'overview' ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'}`}>
              گزارش مالی و تسویه
            </button>
            <button type="button" onClick={() => setTab('products')} className={`border-b-2 pb-3 ${tab === 'products' ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'}`}>
              محصولات و موجودی
            </button>
            <button type="button" onClick={() => setTab('orders')} className={`border-b-2 pb-3 ${tab === 'orders' ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'}`}>
              سفارش‌ها و تحویل ({orders.length.toLocaleString('fa-IR')})
            </button>
          </div>

          {tab === 'overview' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="space-y-6 lg:col-span-7">
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-slate-900">{seller.shopName}</h3>
                    <span className="font-mono-num text-xs text-slate-600">
                      وضعیت: {seller.status} · احراز هویت: {seller.kycStatus}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    کارمزد پلتفرم: {(seller.commissionBps / 100).toFixed(1)}٪ · شبا: {seller.shebaNumber}
                  </p>
                </div>

                {report && (
                  <div className="space-y-4">
                    {report.financialBooks.map((book) => (
                      <section key={book.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                        <div className="flex items-center justify-between gap-3">
                          <h4 className="font-bold text-slate-900">دفتر مالی {book.currencyCode}</h4>
                          <span className="text-[11px] text-slate-500">دفتر مستقل</span>
                        </div>
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                          <div className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs text-slate-500">مجموع ورود</p>
                            <p className="mt-1 break-all font-mono-num text-sm font-bold">{formatBookAmount(book.totalInMinor, book.currencyCode)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs text-slate-500">مجموع خروج</p>
                            <p className="mt-1 break-all font-mono-num text-sm font-bold">{formatBookAmount(book.totalOutMinor, book.currencyCode)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs text-slate-500">مانده دفتر</p>
                            <p className="mt-1 break-all font-mono-num text-sm font-bold">{formatBookAmount(book.bookBalanceMinor, book.currencyCode)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs text-slate-500">درآمد در انتظار تسویه</p>
                            <p className="mt-1 break-all font-mono-num text-sm font-bold">{formatBookAmount(book.pendingSettlementMinor, book.currencyCode)}</p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs text-slate-500">درآمد خالص تسویه‌شده</p>
                            <p className="mt-1 break-all font-mono-num text-sm font-bold">{formatBookAmount(book.settledIncomeMinor, book.currencyCode)}</p>
                          </div>
                        </div>
                      </section>
                    ))}
                    {report.financialBooks.length === 0 && (
                      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">دفترهای مالی هنوز ایجاد نشده‌اند؛ با پشتیبانی تماس بگیرید.</p>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-6 lg:col-span-5">
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-2">
                  <h3 className="text-sm font-bold text-amber-900">تسویه مالی</h3>
                  <p className="text-xs leading-6 text-amber-800">درخواست تسویه بانکی IRR غیرفعال است. تسویه USD/USDT تا تکمیل و تأیید مسیر پرداخت امن و ثبت سند قطعی فعال نمی‌شود.</p>
                  <p className="text-xs leading-6 text-amber-800">مبالغ پرداخت‌نشده فقط در «درآمد در انتظار تسویه» نمایش داده می‌شوند و جزو درآمد خالص تسویه‌شده نیستند.</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">آخرین گردش دفترکل</h3>
                  {report?.recentFinancialEntries.length ? (
                    <div className="divide-y divide-slate-100 text-xs">
                      {report.recentFinancialEntries.map((entry) => (
                        <div key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                          <div>
                            <p className="font-semibold text-slate-900">{entry.description}</p>
                            <p className="text-slate-500">سند #{entry.journalId} · {entry.direction === 'in' ? 'ورود' : 'خروج'}</p>
                          </div>
                          <span className="shrink-0 font-mono-num font-semibold">{formatBookAmount(entry.amountMinor, entry.currencyCode)}</span>
                        </div>
                      ))}
                    </div>
                  ) : <p className="text-xs text-slate-500">هنوز حرکت مالی ثبت‌شده‌ای وجود ندارد.</p>}
                </div>
              </div>
            </div>
          )}

          {tab === 'products' && (
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
              <div className="lg:col-span-6">
                {seller.status === 'approved' ? (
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
                          <option key={c.id} value={c.id}>{c.nameFa}</option>
                        ))}
                      </select>
                      <select value={productType} onChange={(e) => setProductType(e.target.value as ProductType)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                        {Object.entries(PRODUCT_TYPE_LABELS_FA).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                      <select value={deliveryType} onChange={(e) => setDeliveryType(e.target.value as DeliveryType)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                        {Object.entries(DELIVERY_TYPE_LABELS_FA).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                      <select value={priceCurrencyCode} onChange={(e) => setPriceCurrencyCode(e.target.value as 'IRR' | 'USD')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm"><option value="IRR">قیمت‌گذاری به ریال (IRR)</option><option value="USD">قیمت‌گذاری به دلار (USD)</option></select>
                      <input type="number" required min={priceCurrencyCode === 'USD' ? 0.01 : 1} step={priceCurrencyCode === 'USD' ? 0.01 : 1} value={priceInput} onChange={(e) => setPriceInput(e.target.value)} placeholder={priceCurrencyCode === 'USD' ? 'Price in USD' : 'قیمت به ریال'} dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="عنوان محصول" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                      <input type="text" required value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="product-slug" dir="ltr" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                    </div>
                    <input type="text" required value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="خلاصه کوتاه محصول (حداقل ۱۰ کاراکتر)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                    <textarea required rows={3} value={productDesc} onChange={(e) => setProductDesc(e.target.value)} placeholder="توضیحات کامل محصول (حداقل ۲۰ کاراکتر)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />

                    {selectedCat && selectedCat.attributes.length > 0 && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                        <p className="text-xs font-semibold text-slate-800">ویژگی‌های اختصاصی دسته «{selectedCat.nameFa}»</p>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {selectedCat.attributes.map((attr) => (
                            <div key={attr.id} className="space-y-1">
                              <label className="block text-xs text-slate-700">{attr.labelFa} {attr.isRequired ? '*' : ''}</label>
                              {attr.fieldType === 'select' && attr.options ? (
                                <select required={attr.isRequired} value={String(dynAttrs[attr.key] || '')} onChange={(e) => setDynAttrs((prev) => ({ ...prev, [attr.key]: e.target.value }))} className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                                  <option value="">انتخاب کنید</option>
                                  {attr.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                </select>
                              ) : attr.fieldType === 'boolean' ? (
                                <input type="checkbox" checked={Boolean(dynAttrs[attr.key])} onChange={(e) => setDynAttrs((prev) => ({ ...prev, [attr.key]: e.target.checked }))} />
                              ) : (
                                <input type={attr.fieldType === 'number' ? 'number' : 'text'} required={attr.isRequired} value={String(dynAttrs[attr.key] || '')} onChange={(e) => setDynAttrs((prev) => ({ ...prev, [attr.key]: attr.fieldType === 'number' ? Number(e.target.value) : e.target.value }))} className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <button type="submit" className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800">
                      ثبت محصول و ارسال برای بررسی
                    </button>
                  </form>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
                    پس از تأیید فروشگاه توسط مدیر می‌توانید محصول ثبت کنید.
                  </div>
                )}
              </div>

              <div className="space-y-6 lg:col-span-6">
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">محصولات ثبت‌شده و مدیریت فایل / کلید</h3>
                  {myProducts.length === 0 ? (
                    <p className="text-xs text-slate-500">هنوز محصولی ثبت نشده است.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {myProducts.map((p) => (
                        <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                          <div>
                            <p className="font-semibold text-slate-900">{p.title}</p>
                            <p className="font-mono-num text-slate-500">{new Intl.NumberFormat('en-US', { style: 'currency', currency: p.priceCurrencyCode, maximumFractionDigits: p.priceCurrencyCode === 'USD' ? 2 : 0 }).format(p.priceAmountMinor / (p.priceCurrencyCode === 'USD' ? 100 : 1))} · {p.status}</p>
                          </div>
                          <button type="button" onClick={() => loadInventory(p.id)} className="rounded-lg border border-slate-300 px-3 py-1 font-medium text-slate-800 hover:bg-slate-50">
                            مدیریت موجودی
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {selectedProdId && inventory && (
                  <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5 text-xs">
                    <h4 className="text-sm font-bold text-slate-900">موجودی محصول #{selectedProdId}</h4>
                    <div className="text-slate-600">
                      کلیدهای موجود: {inventory.licenseSummary.available} · رزروشده: {inventory.licenseSummary.reserved} · تحویل‌شده: {inventory.licenseSummary.allocated}
                    </div>

                    <form onSubmit={handleUploadLicenseKeys} className="space-y-2">
                      <label className="block font-semibold text-slate-800">افزودن کلید فعال‌سازی (هر کلید در یک خط، رمزنگاری AES-256-GCM)</label>
                      <textarea rows={3} value={licenseKeysText} onChange={(e) => setLicenseKeysText(e.target.value)} dir="ltr" placeholder="KEY-XXXX-YYYY" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono-num" />
                      <button type="submit" className="rounded-lg bg-slate-900 px-4 py-1.5 font-medium text-white">ثبت کلیدها</button>
                    </form>

                    <div className="space-y-2 border-t border-slate-100 pt-4">
                      <label className="block font-semibold text-slate-800">بارگذاری فایل دیجیتال خصوصی (بررسی Magic Bytes + ZIP + ClamAV)</label>
                      <input type="file" disabled={uploadingFile} onChange={handleAssetFileChange} className="block w-full text-xs text-slate-600" />
                      {inventory.assets.length > 0 && (
                        <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                          {inventory.assets.map((a) => (
                            <div key={a.id} className="p-2.5 space-y-0.5">
                              <p className="font-semibold text-slate-900">{a.originalFilename}</p>
                              <p className="font-mono-num text-slate-500">
                                {(a.sizeBytes / 1024).toFixed(1)} KB · اسکن: {a.scanStatus}
                                {a.scanEngine ? ` (${a.scanEngine})` : ''}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'orders' && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900">اقلام سفارش‌های مشتریان شما</h3>
              {orders.length === 0 ? (
                <p className="text-xs text-slate-500">سفارشی برای محصولات شما ثبت نشده است.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {orders.map((row) => (
                    <div key={row.orderItem.id} className="py-3 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold text-slate-900">
                            {row.orderItem.productTitleSnapshot} · <span className="font-mono-num">{row.orderNumber}</span>
                          </p>
                          <p className="text-slate-500">
                            پرداخت: {row.paymentStatus} · تحویل: {row.orderItem.deliveryStatus} · سهم خالص: {formatUSD(row.orderItem.sellerNetAmountIrr)}
                          </p>
                        </div>
                        {row.paymentStatus === 'verified' && row.orderItem.deliveryStatus === 'awaiting_seller' && (
                          <button type="button" onClick={() => setFulfillItemId(fulfillItemId === row.orderItem.id ? null : row.orderItem.id)} className="rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white">
                            ثبت تحویل دستی
                          </button>
                        )}
                      </div>

                      {fulfillItemId === row.orderItem.id && (
                        <form onSubmit={(e) => handleFulfillSubmit(e, row.orderItem.id)} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                          <textarea required rows={2} value={fulfillMessage} onChange={(e) => setFulfillMessage(e.target.value)} placeholder="پیام و راهنمای تحویل برای خریدار" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
                          <input type="text" value={fulfillPayload} onChange={(e) => setFulfillPayload(e.target.value)} placeholder="اطلاعات محرمانه / کد تحویل (رمزنگاری‌شده - اختیاری)" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
                          <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-1.5 font-medium text-white">ارسال تحویل برای خریدار</button>
                        </form>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
