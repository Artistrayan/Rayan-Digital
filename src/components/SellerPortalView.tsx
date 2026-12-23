import React, { useEffect, useState } from 'react';
import {
  DELIVERY_TYPE_LABELS_FA,
  PRODUCT_TYPE_LABELS_FA,
  type DeliveryType,
  type ProductType,
} from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, type AuthSessionState } from '../lib/api.ts';
import type { CategoryDto } from './StorefrontView.tsx';

interface SellerDto {
  id: number;
  shopName: string;
  shopSlug: string;
  description: string;
  shebaNumber: string | null;
  usdtWalletAddress?: string | null;
  usdtNetworkCode?: string | null;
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
    currencyCode: 'IRR' | 'USD';
    lineTotalMinor: number;
    sellerNetAmountMinor: number;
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
  currencyCode: 'IRR' | 'USD' | 'USDT';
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
    currencyCode: 'IRR' | 'USD' | 'USDT';
    entryType: string;
    direction: 'in' | 'out';
    amountMinor: string;
    description: string;
    journalId: number;
    createdAt: string;
  }>;
}

function formatOrderAmount(minor: number, currency: 'IRR' | 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'USD' ? 2 : 0,
    minimumFractionDigits: currency === 'USD' ? 2 : 0,
  }).format(minor / (currency === 'USD' ? 100 : 1));
}

function formatBookAmount(minor: string, currency: 'IRR' | 'USD' | 'USDT'): string {
  const digits = currency === 'IRR' ? 0 : currency === 'USD' ? 2 : 6;
  const rawAmount = BigInt(minor || '0');
  const negative = rawAmount < 0n;
  const amount = negative ? -rawAmount : rawAmount;
  const scale = 10n ** BigInt(digits);
  const whole = (amount / scale).toLocaleString('en-US');
  const fraction = (amount % scale).toString().padStart(digits, '0');
  return `${negative ? '-' : ''}${whole}.${fraction} ${currency}`;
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
  const [myProducts, setMyProducts] = useState<
    Array<{ id: number; categoryId: number; title: string; slug: string; summary: string; description: string; productType: ProductType; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: DeliveryType }>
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
  const [supportPhone, setSupportPhone] = useState('');
  const [usdtWalletAddress, setUsdtWalletAddress] = useState('');
  const [savingSellerSettings, setSavingSellerSettings] = useState(false);

  // New Product Form
  const [categoryId, setCategoryId] = useState<number>(0);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [summary, setSummary] = useState('');
  const [productDesc, setProductDesc] = useState('');
  const [productType, setProductType] = useState<ProductType>('software');
  const [deliveryType, setDeliveryType] = useState<DeliveryType>('auto_file');
  const [priceCurrencyCode, setPriceCurrencyCode] = useState<'IRR' | 'USD'>('IRR');
  const [priceInput, setPriceInput] = useState('0');
  const [productImageFile, setProductImageFile] = useState<File | null>(null);
  const [dynAttrs, setDynAttrs] = useState<Record<string, unknown>>({});

  // Product Inventory (License Keys + Private File Upload)
  const [selectedProdId, setSelectedProdId] = useState<number | null>(null);
  const [inventory, setInventory] = useState<ProductInventoryDto | null>(null);
  const [editingProduct, setEditingProduct] = useState<{
    id: number; categoryId: number; title: string; slug: string; summary: string;
    description: string; productType: ProductType; deliveryType: DeliveryType;
    priceInput: string;
    priceCurrencyCode: 'IRR' | 'USD';
  } | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);
  const [licenseKeysText, setLicenseKeysText] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);

  // Manual Fulfillment
  const [fulfillItemId, setFulfillItemId] = useState<number | null>(null);
  const [fulfillMessage, setFulfillMessage] = useState('');
  const [fulfillPayload, setFulfillPayload] = useState('');

  const loadData = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [shopRes, catRes, prodRes] = await Promise.all([
        apiRequest<{ seller: SellerDto | null; orders?: SellerOrderItemRow[] }>('/sellers/me/shop'),
        apiRequest<{ categories: CategoryDto[] }>('/categories'),
        apiRequest<{
          products: Array<{ id: number; categoryId: number; title: string; slug: string; summary: string; description: string; productType: ProductType; priceIrr: number; priceCurrencyCode: 'IRR' | 'USD'; priceAmountMinor: number; status: string; deliveryType?: DeliveryType }>;
        }>('/products/mine'),
      ]);
      setSeller(shopRes.seller);
      setUsdtWalletAddress(shopRes.seller?.usdtWalletAddress || '');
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
          supportPhone,
        }),
      });
      setNotice('درخواست فروشندگی و احراز هویت با موفقیت ثبت شد و در انتظار بررسی مدیر است.');
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError && err.details?.length) {
        setError(err.details.map((detail) => detail.message).join(' | '));
      } else {
        setError(err instanceof ApiClientError ? err.message : 'ثبت درخواست ناموفق بود.');
      }
    }
  };

  const handleSaveSellerSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSellerSettings(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/sellers/me/shop', {
        method: 'PATCH',
        body: JSON.stringify({ usdtWalletAddress: usdtWalletAddress.trim(), usdtNetworkCode: 'TRC20' }),
      });
      setNotice('آدرس دریافت تتر ذخیره شد. پرداخت و تسویه تتر تا فعال‌شدن تأیید زنجیره‌ای همچنان غیرفعال است.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'ذخیره آدرس کیف پول ناموفق بود.');
    } finally {
      setSavingSellerSettings(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const price = Number(priceInput);
    if (!Number.isFinite(price) || price < 0) {
      setError('قیمت باید عددی معتبر و بزرگ‌تر یا مساوی صفر باشد.');
      return;
    }
    if (productImageFile && !['image/jpeg', 'image/png', 'image/webp'].includes(productImageFile.type)) {
      setError('تصویر محصول باید JPG، PNG یا WebP باشد.');
      return;
    }
    if (productImageFile && productImageFile.size > 5 * 1024 * 1024) {
      setError('حجم تصویر محصول نباید بیشتر از ۵ مگابایت باشد.');
      return;
    }
    try {
      const created = await apiRequest<{ product: { id: number } }>('/products', {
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
          priceAmountMinor: Math.round(price * (priceCurrencyCode === 'USD' ? 100 : 1)),
          attributes: dynAttrs,
          submitForReview: true,
        }),
      });
      if (productImageFile) {
        const file = productImageFile;
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const raw = String(reader.result || '');
            const comma = raw.indexOf(',');
            resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
          };
          reader.onerror = () => reject(new Error('خواندن تصویر ناموفق بود.'));
          reader.readAsDataURL(file);
        });
        await apiRequest(`/products/${created.product.id}/assets`, {
          method: 'POST',
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type,
            contentBase64: base64,
            isPublicPreview: true,
          }),
        });
        setNotice('محصول ثبت شد؛ تصویر آن نیز بارگذاری و برای نمایش پس از تأیید محصول آماده شد.');
      } else {
        setNotice('محصول ثبت شد و به صف بررسی مدیر ارسال گردید.');
      }
      setTitle('');
      setSlug('');
      setSummary('');
      setProductDesc('');
      setPriceInput('0');
      setPriceCurrencyCode('IRR');
      setProductImageFile(null);
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError && err.details?.length) {
        setError(err.details.map((d) => d.message).join(' | '));
      } else {
        setError(err instanceof ApiClientError ? err.message : 'خطا در ثبت محصول یا بارگذاری تصویر.');
      }
    }
  };

  const handleEditProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingProduct(true);
    setError(null);
    setNotice(null);
    const amount = Number(editingProduct.priceInput);
    if (!Number.isFinite(amount) || amount < 0) {
      setError('قیمت محصول باید صفر یا بیشتر باشد.');
      setSavingProduct(false);
      return;
    }
    try {
      await apiRequest(`/products/${editingProduct.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          categoryId: editingProduct.categoryId,
          title: editingProduct.title,
          slug: editingProduct.slug,
          summary: editingProduct.summary,
          description: editingProduct.description,
          productType: editingProduct.productType,
          deliveryType: editingProduct.deliveryType,
          priceCurrencyCode: editingProduct.priceCurrencyCode,
          priceAmountMinor: Math.round(amount * (editingProduct.priceCurrencyCode === 'USD' ? 100 : 1)),
        }),
      });
      setEditingProduct(null);
      setNotice('تغییرات محصول ذخیره شد. اگر مح