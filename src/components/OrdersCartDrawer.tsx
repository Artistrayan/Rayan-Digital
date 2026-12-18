import React, { useEffect, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { apiRequest, ApiClientError, formatToman, type AuthSessionState } from '../lib/api.ts';

interface CartItemDto {
  id: number;
  productId: number;
  quantity: number;
  title: string;
  priceIrr: number;
  deliveryType: string;
}

interface OrderDto {
  id: number;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  totalIrr: number;
  createdAt: string;
}

interface OrderDetailDto {
  order: OrderDto;
  items: Array<{
    id: number;
    productTitleSnapshot: string;
    quantity: number;
    lineTotalIrr: number;
    deliveryTypeSnapshot: string;
    deliveryStatus: string;
    availableAssets: Array<{ id: number; originalFilename: string; sizeBytes: number }>;
    deliveries: Array<{
      id: number;
      deliveryMode: string;
      sellerMessage: string | null;
      decryptedPayload: string | null;
      buyerConfirmedAt: string | null;
    }>;
  }>;
}

interface OrdersCartProps {
  session: AuthSessionState | null;
  cartDrawerOpen: boolean;
  onCloseCart: () => void;
  onCartChanged: () => Promise<void>;
  onRequireAuth: () => void;
}

export function CartDrawer({
  session,
  cartDrawerOpen,
  onCloseCart,
  onCartChanged,
  onRequireAuth,
}: OrdersCartProps) {
  const [items, setItems] = useState<CartItemDto[]>([]);
  const [totalIrr, setTotalIrr] = useState(0);
  const [buyerNotes, setBuyerNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const loadCart = async () => {
    if (!session) return;
    try {
      const res = await apiRequest<{ items: CartItemDto[]; totalIrr: number }>('/cart');
      setItems(res.items);
      setTotalIrr(res.totalIrr);
    } catch {
      // handled cleanly
    }
  };

  useEffect(() => {
    if (cartDrawerOpen && session) {
      loadCart();
    }
  }, [cartDrawerOpen, session]);

  if (!cartDrawerOpen) return null;

  const handleRemove = async (productId: number) => {
    await apiRequest(`/cart/${productId}`, { method: 'DELETE' });
    await loadCart();
    await onCartChanged();
  };

  const handleCheckout = async () => {
    if (!session) {
      onRequireAuth();
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const idem = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const created = await apiRequest<{ order: OrderDto }>('/orders', {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: idem, buyerNotes }),
      });
      await loadCart();
      await onCartChanged();
      setMessage(`سفارش ${created.order.orderNumber} با موفقیت ثبت شد. از بخش سفارش‌ها پرداخت را تکمیل کنید.`);
    } catch (err) {
      setMessage(err instanceof ApiClientError ? err.message : 'ثبت سفارش ناموفق بود.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-md flex-col justify-between bg-white p-6 shadow-xl">
        <div className="space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <h2 className="text-lg font-bold text-slate-900">سبد خرید</h2>
            <button type="button" onClick={onCloseCart} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
              <X className="h-5 w-5" />
            </button>
          </div>

          {message && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
              {message}
            </div>
          )}

          {!session ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-slate-600">برای مشاهده سبد خرید وارد حساب کاربری شوید.</p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white"
              >
                ورود / ثبت‌نام
              </button>
            </div>
          ) : items.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">سبد خرید شما خالی است.</p>
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded-lg border border-slate-200 p-3"
                >
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-900">{item.title}</p>
                    <p className="font-mono-num text-xs text-slate-600">
                      {item.quantity} × {formatToman(item.priceIrr)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemove(item.productId)}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    aria-label="حذف"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}

              <textarea
                value={buyerNotes}
                onChange={(e) => setBuyerNotes(e.target.value)}
                rows={2}
                placeholder="توضیحات یا اطلاعات تحویل (اختیاری)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          )}
        </div>

        {session && items.length > 0 && (
          <div className="border-t border-slate-100 pt-4 space-y-3">
            <div className="flex items-center justify-between text-sm font-bold text-slate-900">
              <span>مبلغ قابل پرداخت</span>
              <span className="font-mono-num">{formatToman(totalIrr)}</span>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={handleCheckout}
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? 'در حال ثبت سفارش...' : 'ثبت نهایی سفارش'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function OrdersView({
  session,
  onRequireAuth,
}: {
  session: AuthSessionState | null;
  onRequireAuth: () => void;
}) {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<OrderDetailDto | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = async () => {
    if (!session) return;
    try {
      const res = await apiRequest<{ orders: OrderDto[] }>('/orders');
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت سفارش‌ها.');
    }
  };

  useEffect(() => {
    loadOrders();
  }, [session]);

  if (!session) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3">
        <p className="text-sm text-slate-600">برای مشاهده سفارش‌ها و دریافت فایل‌های خریداری‌شده وارد شوید.</p>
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

  const openOrderDetail = async (id: number) => {
    setError(null);
    setFeedback(null);
    try {
      const data = await apiRequest<OrderDetailDto>(`/orders/${id}`);
      setSelectedOrder(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت جزئیات سفارش.');
    }
  };

  const handlePayOrder = async (orderId: number) => {
    setError(null);
    setFeedback(null);
    try {
      const idem = `pay_${orderId}_${Date.now()}`;
      const res = await apiRequest<{ redirectUrl?: string }>('/payments/initiate', {
        method: 'POST',
        body: JSON.stringify({ orderId, idempotencyKey: idem }),
      });
      if (res.redirectUrl) {
        setFeedback(`آدرس انتقال به درگاه پرداخت ایجاد شد: ${res.redirectUrl}`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در اتصال به درگاه پرداخت.');
    }
  };

  const handleCancelOrder = async (orderId: number) => {
    setError(null);
    try {
      await apiRequest(`/orders/${orderId}/cancel`, { method: 'POST' });
      await loadOrders();
      await openOrderDetail(orderId);
      setFeedback('سفارش لغو شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'لغو سفارش ممکن نیست.');
    }
  };

  const handleConfirmItem = async (itemId: number, orderId: number) => {
    try {
      await apiRequest(`/orders/items/${itemId}/confirm`, { method: 'POST' });
      await openOrderDetail(orderId);
      await loadOrders();
      setFeedback('دریافت محصول با موفقیت تأیید شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در تأیید دریافت.');
    }
  };

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-slate-900">سفارش‌ها و تحویل محصولات</h2>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{feedback}</div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-5">
          {orders.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
              هنوز سفارشی ثبت نکرده‌اید.
            </div>
          ) : (
            orders.map((ord) => (
              <div
                key={ord.id}
                onClick={() => openOrderDetail(ord.id)}
                className={`cursor-pointer rounded-xl border p-4 transition-colors ${
                  selectedOrder?.order.id === ord.id
                    ? 'border-slate-900 bg-white'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono-num text-sm font-bold text-slate-900">
                    {ord.orderNumber}
                  </span>
                  <span className="font-mono-num text-sm font-semibold text-slate-900">
                    {formatToman(ord.totalIrr)}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2 text-xs text-slate-600">
                  <span>وضعیت سفارش: {ord.status}</span>
                  <span aria-hidden="true">·</span>
                  <span>پرداخت: {ord.paymentStatus}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="lg:col-span-7">
          {selectedOrder ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="font-mono-num text-base font-bold text-slate-900">
                    سفارش {selectedOrder.order.orderNumber}
                  </h3>
                  <p className="text-xs text-slate-500">
                    وضعیت: {selectedOrder.order.status} · پرداخت: {selectedOrder.order.paymentStatus}
                  </p>
                </div>
                <div className="flex gap-2">
                  {selectedOrder.order.paymentStatus !== 'verified' &&
                    selectedOrder.order.status !== 'cancelled' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handlePayOrder(selectedOrder.order.id)}
                          className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                        >
                          پرداخت آنلاین
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCancelOrder(selectedOrder.order.id)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          لغو سفارش
                        </button>
                      </>
                    )}
                </div>
              </div>

              <div className="space-y-4">
                {selectedOrder.items.map((item) => (
                  <div key={item.id} className="rounded-lg border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-slate-900">
                        {item.productTitleSnapshot}
                      </span>
                      <span className="font-mono-num text-xs font-semibold text-slate-800">
                        {formatToman(item.lineTotalIrr)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      وضعیت تحویل: {item.deliveryStatus} · تعداد: {item.quantity}
                    </p>

                    {item.deliveries.map((del) => (
                      <div key={del.id} className="rounded-md bg-slate-50 p-3 text-xs space-y-1.5">
                        {del.sellerMessage && <p className="text-slate-700">پیام تحویل: {del.sellerMessage}</p>}
                        {del.decryptedPayload && (
                          <pre className="font-mono-num overflow-x-auto rounded bg-white p-2 text-slate-900 border border-slate-200">
                            {del.decryptedPayload}
                          </pre>
                        )}
                      </div>
                    ))}

                    {item.deliveryStatus === 'seller_submitted' && (
                      <button
                        type="button"
                        onClick={() => handleConfirmItem(item.id, selectedOrder.order.id)}
                        className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
                      >
                        تأیید دریافت محصول
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              یک سفارش را برای مشاهده جزئیات، پرداخت یا دریافت اقلام دیجیتال انتخاب کنید.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
