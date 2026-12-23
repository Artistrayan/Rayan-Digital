import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, ShoppingBag, Star, Store, X } from 'lucide-react';
import {
  DELIVERY_TYPE_LABELS_FA,
  PRODUCT_TYPE_LABELS_FA,
  type CategoryAttributeDefinitionDto,
  type DeliveryType,
  type ProductType,
} from '../../packages/contracts/index.ts';
import { apiRequest, ApiClientError, type AuthSessionState } from '../lib/api.ts';

export interface CategoryDto {
  id: number;
  parentId: number | null;
  nameFa: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  attributes: CategoryAttributeDefinitionDto[];
}

interface ProductReviewDto {
  id: number;
  rating: number;
  title: string | null;
  body: string;
  createdAt: string;
  buyerName: string;
}

interface ProductReviewResponse {
  reviews: ProductReviewDto[];
  summary: { count: number; averageRating: number };
}

export interface ProductListItem {
  id: number;
  sellerId: number | null;
  isPlatformOwned: boolean;
  categoryId: number;
  categoryNameFa: string;
  categorySlug: string;
  sellerShopName: string | null;
  sellerShopSlug: string | null;
  title: string;
  slug: string;
  summary: string;
  description: string;
  productType: ProductType;
  deliveryType: DeliveryType;
  priceIrr: number;
  compareAtPriceIrr: number | null;
  priceCurrencyCode: 'IRR' | 'USD';
  priceAmountMinor: number;
  compareAtPriceAmountMinor: number | null;
  status: string;
  attributes: Record<string, unknown>;
  manualInstructions: string | null;
  salesCount: number;
}

interface PublicSellerShopResponse {
  shop: {
    id: number;
    shopName: string;
    shopSlug: string;
    description: string;
    kycStatus: string;
    createdAt: string;
    ratingCount: number;
    averageRating: number;
  };
  products: Array<{
    id: number;
    title: string;
    slug: string;
    summary: string;
    priceIrr: number;
    priceCurrencyCode: 'IRR' | 'USD';
    priceAmountMinor: number;
    deliveryType: DeliveryType;
  }>;
}

interface StorefrontViewProps {
  session: AuthSessionState | null;
  onRequireAuth: () => void;
  onCartUpdated: () => Promise<void>;
}

export function StorefrontView({
  session,
  onRequireAuth,
  onCartUpdated,
}: StorefrontViewProps) {
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [products, setProducts] = useState<ProductListItem[]>([]);
  const [totalProducts, setTotalProducts] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 12;

  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [selectedProductType, setSelectedProductType] = useState<string>('');
  const [selectedDeliveryType, setSelectedDeliveryType] = useState<string>('');
  const [sortBy, setSortBy] = useState<'newest' | 'price_asc' | 'price_desc' | 'popular'>('newest');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dynamicFilters, setDynamicFilters] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeProduct, setActiveProduct] = useState<ProductListItem | null>(null);
  const [activeSeller, setActiveSeller] = useState<PublicSellerShopResponse | null>(null);
  const [addingId, setAddingId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [productReviews, setProductReviews] = useState<ProductReviewDto[]>([]);
  const [reviewSummary, setReviewSummary] = useState({ count: 0, averageRating: 0 });
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewBody, setReviewBody] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ categories: CategoryDto[] }>('/categories')
      .then((res) => setCategories(res.categories))
      .catch((err) => {
        setCategories([]);
        if (err instanceof ApiClientError) {
          setError(err.requestId ? `${err.message} (کد پیگیری: ${err.requestId})` : err.message);
        } else {
          setError('خطا در دریافت دسته‌بندی‌ها.');
        }
      });
  }, []);

  useEffect(() => {
    let active = true;
    if (!activeProduct) {
      setProductReviews([]);
      setReviewSummary({ count: 0, averageRating: 0 });
      return;
    }
    apiRequest<ProductReviewResponse>(`/products/${encodeURIComponent(activeProduct.slug)}/reviews`)
      .then((res) => {
        if (!active) return;
        setProductReviews(res.reviews);
        setReviewSummary(res.summary);
      })
      .catch(() => {
        if (active) {
          setProductReviews([]);
          setReviewSummary({ count: 0, averageRating: 0 });
        }
      });
    return () => { active = false; };
  }, [activeProduct]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    params.set('sort', sortBy);
    if (selectedCategory) params.set('category', selectedCategory);
    if (selectedProductType) params.set('productType', selectedProductType);
    if (selectedDeliveryType) params.set('deliveryType', selectedDeliveryType);
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    for (const [k, v] of Object.entries(dynamicFilters)) {
      if (v) params.set(`attr_${k}`, v);
    }

    fetch(`/api/v1/products?${params.toString()}`, { credentials: 'include' })
      .then(async (res) => {
        const json = (await res.json()) as {
          success: boolean;
          data?: { products: ProductListItem[] };
          meta?: { total?: number };
          error?: { message: string; requestId?: string };
        };
        if (!res.ok || !json.success || !json.data) {
          const baseMessage = json.error?.message || 'خطا در بارگذاری محصولات.';
          throw new Error(json.error?.requestId ? `${baseMessage} (کد پیگیری: ${json.error.requestId})` : baseMessage);
        }
        if (active) {
          setProducts(json.data.products);
          setTotalProducts(json.meta?.total ?? json.data.products.length);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'خطا در بارگذاری محصولات.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedCategory, selectedProductType, selectedDeliveryType, sortBy, searchQuery, dynamicFilters, page]);

  const activeCategoryObj = categories.find((c) => c.slug === selectedCategory) || null;
  const totalPages = Math.max(1, Math.ceil(totalProducts / pageSize));

  const handleAddToCart = async (productId: number) => {
    const selected = products.find((item) => item.id === productId)
      ?? (activeProduct?.id === productId ? activeProduct : null);
    if (selected?.priceCurrencyCode === 'USD') {
      setError('قیمت دلاری فعلاً فقط برای نمایش است؛ خرید این محصول تا فعال‌شدن پرداخت USDT امکان‌پذیر نیست.');
      return;
    }
    if (!session) {
      onRequireAuth();
      return;
    }
    setAddingId(productId);
    setFeedback(null);
    setError(null);
    try {
      await apiRequest('/cart', {
        method: 'POST',
        body: JSON.stringify({ productId, quantity: 1 }),
      });
      await onCartUpdated();
      setFeedback('محصول به سبد خرید اضافه شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در افزودن به سبد خرید.');
    } finally {
      setAddingId(null);
    }
  };

  const submitProductReview = async () => {
    if (!activeProduct) return;
    if (!session) {
      onRequireAuth();
      return;
    }
    setReviewSubmitting(true);
    setReviewError(null);
    setReviewNotice(null);
    try {
      await apiRequest(`/products/${encodeURIComponent(activeProduct.slug)}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          rating: reviewRating,
          ...(reviewTitle.trim() ? { title: reviewTitle.trim() } : {}),
          body: reviewBody.trim(),
        }),
      });
      setReviewTitle('');
      setReviewBody('');
      setReviewRating(5);
      setReviewNotice('نظر شما ثبت شد و پس از بررسی مدیر منتشر خواهد شد.');
    } catch (err) {
      setReviewError(err instanceof ApiClientError ? err.message : 'ثبت نظر انجام نشد.');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const openSellerShop = async (slug: string) => {
    setError(null);
    try {
      const data = await apiRequest<PublicSellerShopResponse>(`/sellers/${slug}`);
      setActiveSeller(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'اطلاعات فروشگاه یافت نشد.');
    }
  };

  return (
    <div className="space-y-12">
      {/* Editorial Hero Split */}
      <section className="grid grid-cols-1 items-stretch gap-8 border-b border-slate-200 pb-10 lg:grid-cols-12">
        <div className="flex flex-col justify-between space-y-6 lg:col-span-6">
          <div className="space-y-4">
            <p className="text-xs font-medium text-slate-500">
              Rayan Digital Market · بازار محصولات دیجیتال ایران
            </p>
            <h1 className="text-3xl font-bold leading-tight text-slate-900 lg:text-4xl" style={{ textWrap: 'balance' }}>
              خرید و فروش مستقیم نرم‌افزار، لایسنس، قالب و خدمات دیجیتال
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-slate-600">
              زیرساخت یکپارچه تحویل خودکار فایل و کلید فعال‌سازی رمزنگاری‌شده، تحویل دستی با تأیید خریدار و تسویه شفاف چندفروشندگی.
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="جستجوی نرم‌افزار، لایسنس، قالب یا خدمت..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-10 pl-4 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <select
              value={selectedProductType}
              onChange={(e) => {
                setSelectedProductType(e.target.value);
                setPage(1);
              }}
              aria-label="نوع محصول"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              <option value="">همه انواع محصول</option>
              {Object.entries(PRODUCT_TYPE_LABELS_FA).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100 lg:col-span-6">
          <img
            src="/src/assets/images/hero_digital_marketplace_1797601561548.jpg"
            alt="محیط دیجیتال رایان مارکت"
            referrerPolicy="no-referrer"
            className="h-64 w-full object-cover lg:h-full"
          />
        </div>
      </section>

      {/* Dynamic Category Filter Tabs & Attribute Filters */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('');
                setDynamicFilters({});
                setPage(1);
              }}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selectedCategory === ''
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              همه دسته‌بندی‌ها
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.slug);
                  setDynamicFilters({});
                  setPage(1);
                }}
                className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategory === cat.slug
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {cat.nameFa}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedDeliveryType}
              onChange={(e) => {
     