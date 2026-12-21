import { useEffect, useState } from 'react';
import { Bell, CheckCheck, X } from 'lucide-react';
import { apiRequest, ApiClientError, type AuthSessionState } from '../lib/api.ts';

interface NotificationItem {
  id: number;
  eventType: string;
  title: string;
  body: string;
  deliveryStatus: string;
  readAt: string | null;
  createdAt: string;
}

interface NotificationPrefs {
  emailOrderUpdates: boolean;
  emailSellerUpdates: boolean;
  emailSecurityAlerts: boolean;
  smsOrderUpdates: boolean;
  smsSecurityAlerts: boolean;
  inAppEnabled: boolean;
}

export function NotificationsModal({
  isOpen,
  onClose,
  session,
  onUnreadCountChange,
}: {
  isOpen: boolean;
  onClose: () => void;
  session: AuthSessionState | null;
  onUnreadCountChange: (count: number) => void;
}) {
  const [tab, setTab] = useState<'feed' | 'prefs'>('feed');
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [channels, setChannels] = useState<{ emailConfigured: boolean; smsConfigured: boolean } | null>(null);
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadFeed = async () => {
    if (!session) return;
    try {
      const data = await apiRequest<{
        notifications: NotificationItem[];
        unreadCount: number;
        channels: { emailConfigured: boolean; smsConfigured: boolean };
      }>('/notifications');
      setItems(data.notifications);
      setChannels(data.channels);
      onUnreadCountChange(data.unreadCount);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت اعلان‌ها.');
    }
  };

  const loadPrefs = async () => {
    if (!session) return;
    try {
      const data = await apiRequest<{ preferences: NotificationPrefs }>('/notifications/preferences');
      setPrefs(data.preferences);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت تنظیمات.');
    }
  };

  useEffect(() => {
    if (isOpen && session) {
      setError(null);
      setNotice(null);
      loadFeed();
      loadPrefs();
    }
  }, [isOpen, session]);

  if (!isOpen || !session) return null;

  const markOneRead = async (id: number) => {
    try {
      await apiRequest(`/notifications/${id}/read`, { method: 'PATCH' });
      await loadFeed();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در علامت‌گذاری اعلان.');
    }
  };

  const markAllRead = async () => {
    setBusy(true);
    try {
      await apiRequest('/notifications/read-all', { method: 'POST' });
      await loadFeed();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در به‌روزرسانی اعلان‌ها.');
    } finally {
      setBusy(false);
    }
  };

  const updatePref = async (key: keyof NotificationPrefs, value: boolean) => {
    if (!prefs) return;
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{ preferences: NotificationPrefs }>('/notifications/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ [key]: value }),
      });
      setPrefs(data.preferences);
      setNotice('تنظیمات اعلان‌ها ذخیره شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در ذخیره تنظیمات.');
    }
  };

  const requestVerifyEmail = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        emailDeliveryStatus: string;
        emailError?: string;
        alreadyVerified?: boolean;
      }>('/notifications/email-verification/request', { method: 'POST' });
      if (res.alreadyVerified) {
        setNotice('ایمیل حساب شما قبلاً تأیید شده است.');
      } else if (res.emailDeliveryStatus === 'sent') {
        setNotice('لینک تأیید ایمیل با موفقیت ارسال شد.');
      } else {
        setError(res.emailError || 'ارسال ایمیل انجام نشد؛ سرویس SMTP پیکربندی نشده است.');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در درخواست تأیید ایمیل.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-slate-900" />
            <h2 className="text-base font-bold text-slate-900">مرکز اعلان‌ها و ارتباطات</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="بستن"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-6 border-b border-slate-100 px-6 text-xs font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setTab('feed')}
            className={`border-b-2 py-3 transition-colors ${
              tab === 'feed' ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'
            }`}
          >
            اعلان‌های من
          </button>
          <button
            type="button"
            onClick={() => setTab('prefs')}
            className={`border-b-2 py-3 transition-colors ${
              tab === 'prefs' ? 'border-slate-900 text-slate-900' : 'border-transparent hover:text-slate-900'
            }`}
          >
            تنظیمات کانال‌ها و تأیید ایمیل
          </button>
        </div>

        <div className="overflow-y-auto p-6 space-y-4">
          {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
          {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</div>}

          {tab === 'feed' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>
                  ایمیل: {channels?.emailConfigured ? 'متصل' : 'پیکربندی‌نشده'} · پیامک:{' '}
                  {channels?.smsConfigured ? 'متصل' : 'پیکربندی‌نشده'}
                </span>
                <button
                  type="button"
                  disabled={busy || items.every((i) => i.readAt)}
                  onClick={markAllRead}
                  className="flex items-center gap-1 font-medium text-slate-700 hover:text-slate-900 disabled:opacity-40"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>خواندن همه</span>
                </button>
              </div>

              {items.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">اعلانی برای نمایش وجود ندارد.</p>
              ) : (
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className={`p-3.5 text-xs space-y-1 ${item.readAt ? 'bg-white' : 'bg-slate-50'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-slate-900">{item.title}</p>
                        {!item.readAt && (
                          <button
                            type="button"
                            onClick={() => markOneRead(item.id)}
                            className="shrink-0 text-[11px] font-medium text-emerald-700 hover:underline"
                          >
                            خواندم
                          </button>
                        )}
                      </div>
                      <p className="leading-relaxed text-slate-600">{item.body}</p>
                      <p className="font-mono-num text-[11px] text-slate-400">
                        {new Date(item.createdAt).toLocaleString('fa-IR')}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 p-4 space-y-2 text-xs">
                <p className="font-semibold text-slate-900">وضعیت تأیید ایمیل حساب</p>
                <p className="text-slate-600">
                  {session.user.email} · {session.user.emailVerified ? 'تأییدشده' : 'تأییدنشده'}
                </p>
                {!session.user.emailVerified && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={requestVerifyEmail}
                    className="mt-1 rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    ارسال لینک تأیید ایمیل
                  </button>
                )}
              </div>

              {prefs && (
                <div className="space-y-2.5 text-xs">
                  {(
                    [
                      ['inAppEnabled', 'اعلان‌های درون‌برنامه‌ای'],
                      ['emailOrderUpdates', 'ایمیل وضعیت سفارش‌ها و پرداخت'],
                      ['emailSellerUpdates', 'ایمیل وضعیت فروشگاه و محصولات'],
                      ['emailSecurityAlerts', 'ایمیل هشدارهای امنیتی'],
                      ['smsOrderUpdates', 'پیامک وضعیت سفارش‌ها'],
                      ['smsSecurityAlerts', 'پیامک هشدارهای امنیتی'],
                    ] as Array<[keyof NotificationPrefs, string]>
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5"
                    >
                      <span className="text-slate-800">{label}</span>
                      <input
                        type="checkbox"
                        checked={Boolean(prefs[key])}
                        onChange={(e) => updatePref(key, e.target.checked)}
                        className="h-4 w-4 accent-slate-900"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
