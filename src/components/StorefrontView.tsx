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
                setSelectedDeliveryType(e.target.value);
                setPage(1);
              }}
              aria-label="روش تحویل"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
            >
              <option value="">همه روش‌های تحویل</option>
              {Object.entries(DELIVERY_TYPE_LABELS_FA).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as typeof sortBy);
                setPage(1);
              }}
              aria-label="مرتب‌سازی"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
            >
              <option value="newest">جدیدترین</option>
              <option value="popular">پرفروش‌ترین</option>
              <option value="price_asc">ارزان‌ترین</option>
              <option value="price_desc">گران‌ترین</option>
            </select>
          </div>
        </div>

        {activeCategoryObj && activeCategoryObj.attributes.some((a) => a.isFilterable) && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3">
            <span className="text-xs font-semibold text-slate-700">فیلترهای اختصاصی دسته:</span>
            {activeCategoryObj.attributes
              .filter((a) => a.isFilterable)
              .map((attr) => (
                <div key={attr.id} className="flex items-center gap-2">
                  <label className="text-xs text-slate-600">{attr.labelFa}:</label>
                  {attr.fieldType === 'select' && attr.options ? (
                    <select
                      value={dynamicFilters[attr.key] || ''}
                      onChange={(e) => {
                        setDynamicFilters((prev) => ({ ...prev, [attr.key]: e.target.value }));
                        setPage(1);
                      }}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                    >
                      <option value="">همه</option>
                      {attr.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : attr.fieldType === 'boolean' ? (
                    <select
                      value={dynamicFilters[attr.key] || ''}
                      onChange={(e) => {
                        setDynamicFilters((prev) => ({ ...prev, [attr.key]: e.target.value }));
                        setPage(1);
                      }}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                    >
                      <option value="">همه</option>
                      <option value="true">بله</option>
                      <option value="false">خیر</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={dynamicFilters[attr.key] || ''}
                      onChange={(e) => {
                        setDynamicFilters((prev) => ({ ...prev, [attr.key]: e.target.value }));
                        setPage(1);
                      }}
                      className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-800"
                    />
                  )}
                </div>
              ))}
          </div>
        )}

        {feedback && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            {feedback}
          </div>
        )}
      </section>

      {/* Catalog Grid */}
      <section className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">فهرست محصولات دیجیتال</h2>
          <span className="font-mono-num text-xs text-slate-500">
            {totalProducts.toLocaleString('fa-IR')} محصول
          </span>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-72 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
              />
            ))}
          </div>
        ) : error ? null : products.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
            <p className="text-sm text-slate-600">
              محصولی مطابق فیلترهای انتخابی یافت نشد.
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {products.map((product) => (
                <article
                  key={product.id}
                  className="flex flex-col justify-between overflow-hidden rounded-xl border border-slate-200 bg-white transition-transform duration-150 hover:-translate-y-0.5"
                >
                  <div>
                    <div className="aspect-4/3 w-full overflow-hidden bg-slate-100">
                      <img
                        src={`/api/v1/products/${encodeURIComponent(product.slug)}/preview-image`}
                        onError={(event) => {
                          event.currentTarget.onerror = null;
                          event.currentTarget.src = "/src/assets/images/product_software_pack_1797601563144.jpg";
                        }}
                        alt={product.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="space-y-2.5 p-5">
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{product.categoryNameFa}</span>
                        <span aria-hidden="true">·</span>
                        <span>{PRODUCT_TYPE_LABELS_FA[product.productType] || product.productType}</span>
                      </div>
                      <h3
                        onClick={() => setActiveProduct(product)}
                        className="cursor-pointer text-base font-semibold leading-snug text-slate-900 hover:text-emerald-700"
                      >
                        {product.title}
                      </h3>
                      <p className="line-clamp-2 text-xs leading-relaxed text-slate-600">
                        {product.summary}
                      </p>
                      <p className="text-xs text-slate-500">
                        عرضه‌کننده:{' '}
                        {product.isPlatformOwned ? (
                          'فروشگاه رسمی Rayan'
                        ) : product.sellerShopSlug ? (
                          <button
                            type="button"
                            onClick={() => openSellerShop(product.sellerShopSlug!)}
                            className="font-medium text-slate-800 underline underline-offset-4 hover:text-emerald-700"
                          >
                            {product.sellerShopName || 'فروشنده تأییدشده'}
                          </button>
                        ) : (
                          'فروشنده تأییدشده'
                        )}
                        {' · '}
                        {DELIVERY_TYPE_LABELS_FA[product.deliveryType] || product.deliveryType}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3.5">
                    <div>
                      <span className="font-mono-num text-sm font-bold text-slate-900">
                        {new Intl.NumberFormat('en-US', { style: 'currency', currency: product.priceCurrencyCode, maximumFractionDigits: product.priceCurrencyCode === 'USD' ? 2 : 0 }).format(product.priceAmountMinor / (product.priceCurrencyCode === 'USD' ? 100 : 1))}
                      </span>
                      {(product.compareAtPriceAmountMinor ?? product.compareAtPriceIrr ?? 0) > 0 && (
                        <span className="font-mono-num mr-2 text-xs text-slate-400 line-through">
                          {new Intl.NumberFormat('en-US', { style: 'currency', currency: product.priceCurrencyCode, maximumFractionDigits: product.priceCurrencyCode === 'USD' ? 2 : 0 }).format((product.compareAtPriceAmountMinor ?? product.compareAtPriceIrr ?? 0) / (product.priceCurrencyCode === 'USD' ? 100 : 1))}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveProduct(product)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        جزئیات
                      </button>
                      {product.priceCurrencyCode === 'USD' ? (
                        <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-800 whitespace-nowrap">فعلاً فقط نمایش قیمت</span>
                      ) : (
                        <button
                          type="button"
                          disabled={addingId === product.id}
                          onClick={() => handleAddToCart(product.id)}
                          className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <ShoppingBag className="h-3.5 w-3.5" />
                          <span>خرید</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-3 pt-4">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                  <span>صفحه قبل</span>
                </button>
                <span className="font-mono-num text-xs text-slate-600">
                  صفحه {page.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40"
                >
                  <span>صفحه بعد</span>
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Product Detail Modal */}
      {activeProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="space-y-1">
                <p className="text-xs text-slate-500">
                  {activeProduct.categoryNameFa} · {PRODUCT_TYPE_LABELS_FA[activeProduct.productType]}
                </p>
                <h3 className="text-xl font-bold text-slate-900">{activeProduct.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveProduct(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-5 space-y-5">
              <p className="text-sm leading-relaxed text-slate-700">{activeProduct.description}</p>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
                <h4 className="text-xs font-semibold text-slate-900">مشخصات فنی و تحویل</h4>
                <div className="grid grid-cols-2 gap-2 text-xs text-slate-700">
                  <div>
                    <span className="text-slate-500">روش تحویل: </span>
                    <span>{DELIVERY_TYPE_LABELS_FA[activeProduct.deliveryType]}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">عرضه‌کننده: </span>
                    <span>
                      {activeProduct.isPlatformOwned
                        ? 'فروشگاه رسمی Rayan'
                        : activeProduct.sellerShopName}
                    </span>
                  </div>
                  {Object.entries(activeProduct.attributes || {}).map(([k, v]) => {
                    const productCategory = categories.find((c) => c.id === activeProduct.categoryId);
                    const def = productCategory?.attributes.find((a) => a.key === k);
                    const label = def?.labelFa || k;
                    let displayValue: string;
                    if (typeof v === 'boolean') {
                      displayValue = v ? 'بله' : 'خیر';
                    } else if (def?.fieldType === 'select' && def.options) {
                      displayValue = def.options.find((opt) => opt.value === String(v))?.label || String(v);
                    } else if (Array.isArray(v)) {
                      displayValue = v.join('، ');
                    } else {
                      displayValue = String(v);
                    }
                    return (
                      <div key={k}>
                        <span className="text-slate-500">{label}: </span>
                        <span className="font-mono-num">{displayValue}</span>
                      </div>
                    );
                  })}
                </div>
                {activeProduct.manualInstructions && (
                  <p className="border-t border-slate-200 pt-2 text-xs text-slate-600">
                    راهنمای تحویل دستی: {activeProduct.manualInstructions}
                  </p>
                )}
              </div>

              <section className="space-y-4 border-t border-slate-100 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h4 className="text-sm font-bold text-slate-900">امتیاز و دیدگاه خریداران</h4>
                  <div className="text-sm font-semibold text-slate-900">
                    {reviewSummary.averageRating.toLocaleString('fa-IR', { maximumFractionDigits: 2 })} از ۵
                    <span className="mr-2 text-xs font-normal text-slate-500">({reviewSummary.count.toLocaleString('fa-IR')} نظر تأییدشده)</span>
                  </div>
                </div>
                {productReviews.length === 0 ? (
                  <p className="text-xs text-slate-500">هنوز دیدگاه تأییدشده‌ای برای این محصول ثبت نشده است.</p>
                ) : (
                  <div className="max-h-64 space-y-3 overflow-y-auto">
                    {productReviews.map((review) => (
                      <article key={review.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-slate-800">{review.buyerName}</span>
                          <span className="text-xs font-bold text-amber-700">{review.rating.toLocaleString('fa-IR')} از ۵</span>
                        </div>
                        {review.title && <h5 className="mt-2 text-xs font-semibold text-slate-900">{review.title}</h5>}
                        <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{review.body}</p>
                        <p className="mt-2 text-[10px] text-slate-400">{new Date(review.createdAt).toLocaleDateString('fa-IR')}</p>
                      </article>
                    ))}
                  </div>
                )}
                <div className="rounded-lg border border-slate-200 p-3">
                  <h5 className="text-xs font-semibold text-slate-900">ثبت دیدگاه درباره این خرید</h5>
                  <p className="mt-1 text-[11px] text-slate-500">ثبت نظر فقط برای خریدهای پرداخت‌شده و تحویل‌گرفته‌شده امکان‌پذیر است. نظر پس از تأیید مدیر نمایش داده می‌شود.</p>
                  {!session ? (
                    <button type="button" onClick={onRequireAuth} className="mt-3 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50">ورود برای ثبت نظر</button>
                  ) : (
                    <div className="mt-3 space-y-2">
                      <label className="block text-xs text-slate-600" htmlFor="review-rating">امتیاز</label>
                      <select id="review-rating" value={reviewRating} onChange={(e) => setReviewRating(Number(e.target.value))} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800">
                        {[5, 4, 3, 2, 1].map((rating) => <option key={rating} value={rating}>{rating} از ۵</option>)}
                      </select>
                      <input value={reviewTitle} onChange={(e) => setReviewTitle(e.target.value)} maxLength={120} placeholder="عنوان دیدگاه (اختیاری)" className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900" />
                      <textarea value={reviewBody} onChange={(e) => setReviewBody(e.target.value)} minLength={20} maxLength={3000} rows={3} placeholder="تجربه خرید خود را بنویسید (حداقل ۲۰ کاراکتر)" className="w-full resize-y rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900" />
                      {reviewError && <p role="alert" className="text-xs text-red-700">{reviewError}</p>}
                      {reviewNotice && <p role="status" className="text-xs text-emerald-700">{reviewNotice}</p>}
                      <button type="button" disabled={reviewSubmitting || reviewBody.trim().length < 20} onClick={submitProductReview} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50">
                        {reviewSubmitting ? 'در حال ثبت...' : 'ارسال دیدگاه'}
                      </button>
                    </div>
                  )}
                </div>
              </section>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <div>
                  <span className="font-mono-num text-lg font-bold text-slate-900">
                    {new Intl.NumberFormat('en-US', { style: 'currency', currency: activeProduct.priceCurrencyCode, maximumFractionDigits: activeProduct.priceCurrencyCode === 'USD' ? 2 : 0 }).format(activeProduct.priceAmountMinor / (activeProduct.priceCurrencyCode === 'USD' ? 100 : 1))}
                  </span>
                  {activeProduct.priceCurrencyCode === 'USD' && <p className="mt-1 text-[11px] text-amber-700">قیمت دلاری فقط جهت نمایش است؛ پرداخت این محصول فعلاً فعال نیست.</p>}
                </div>
                {activeProduct.priceCurrencyCode === 'USD' ? (
                  <span className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-800">خرید در آینده فعال می‌شود</span>
                ) : (
                  <button
                    type="button"
                    disabled={addingId === activeProduct.id}
                    onClick={() => handleAddToCart(activeProduct.id)}
                    className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    افزودن به سبد خرید
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Public Seller Storefront Modal */}
      {activeSeller && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-slate-900">
                  <Store className="h-4 w-4" />
                  <h3 className="text-lg font-bold">{activeSeller.shop.shopName}</h3>
                </div>
                <p className="text-xs text-slate-500">
                  {activeSeller.shop.shopSlug} · احراز هویت: {activeSeller.shop.kycStatus}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveSeller(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-700">{activeSeller.shop.description}</p>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
              <span className="font-mono-num text-sm font-bold text-slate-900">
                {activeSeller.shop.ratingCount > 0 ? activeSeller.shop.averageRating.toFixed(2) : '—'} / 5
              </span>
              <span className="text-xs text-slate-500">
                {activeSeller.shop.ratingCount.toLocaleString('fa-IR')} ارزیابی تأییدشده خریداران
              </span>
            </div>
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-900">
                محصولات تأییدشده ({activeSeller.products.length})
              </h4>
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                {activeSeller.products.map((p) => (
                  <div key={p.id} className="flex items-center justify-between p-3 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">{p.title}</p>
                      <p className="text-slate-500">{DELIVERY_TYPE_LABELS_FA[p.deliveryType]}</p>
                    </div>
                    <span className="font-mono-num font-bold text-slate-900">
                      {new Intl.NumberFormat('en-US', { style: 'currency', currency: p.priceCurrencyCode, maximumFractionDigits: p.priceCurrencyCode === 'USD' ? 2 : 0 }).format(p.priceAmountMinor / (p.priceCurrencyCode === 'USD' ? 100 : 1))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
