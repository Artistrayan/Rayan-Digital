import React, { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { apiRequest, ApiClientError, setAuthTokens, type AuthSessionState } from '../lib/api.ts';
import { signInWithGoogle } from '../lib/firebase.ts';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentSession: AuthSessionState | null;
  onAuthenticated: (session: AuthSessionState) => void;
  onLogout: () => Promise<void>;
}

export function AuthModal({
  isOpen,
  onClose,
  currentSession,
  onAuthenticated,
  onLogout,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetSentToken, setResetSentToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [adminClaimStatus, setAdminClaimStatus] = useState<{
    claimed: boolean;
    requiresPasscode: boolean;
  } | null>(null);
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    apiRequest<{ claimed: boolean; requiresPasscode: boolean }>('/auth/bootstrap-admin/status')
      .then(setAdminClaimStatus)
      .catch(() => setAdminClaimStatus(null));
  }, [isOpen, currentSession]);

  if (!isOpen) return null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<AuthSessionState>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAuthTokens(data.csrfToken || null, data.sessionToken || null);
      onAuthenticated(data);
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'ورود ناموفق بود.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<AuthSessionState>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, fullName, phone }),
      });
      setAuthTokens(data.csrfToken || null, data.sessionToken || null);
      onAuthenticated(data);
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'ثبت‌نام ناموفق بود.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      const cred = await signInWithGoogle();
      const idToken = await cred.user.getIdToken();
      const data = await apiRequest<AuthSessionState>('/auth/firebase', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });
      setAuthTokens(data.csrfToken || null, data.sessionToken || null);
      onAuthenticated(data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ورود با گوگل ناموفق بود.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string; developmentResetToken?: string }>(
        '/auth/password-reset/request',
        { method: 'POST', body: JSON.stringify({ email }) },
      );
      setNotice(res.message);
      if (res.developmentResetToken) {
        setResetSentToken(res.developmentResetToken);
        setResetToken(res.developmentResetToken);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در درخواست بازیابی.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      await apiRequest('/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      setNotice('رمز عبور با موفقیت تغییر کرد. اکنون وارد شوید.');
      setMode('login');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'توکن نامعتبر است.');
    } finally {
      setLoading(false);
    }
  };

  const handleClaimSuperAdmin = async () => {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      await apiRequest('/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify(bootstrapPasscode ? { passcode: bootstrapPasscode } : {}),
      });
      const refreshed = await apiRequest<AuthSessionState>('/auth/me');
      onAuthenticated(refreshed);
      setNotice('نقش مدیر ارشد کل برای حساب شما فعال شد.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در فعال‌سازی مدیریت.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <h2 className="text-lg font-bold text-slate-900">
            {currentSession ? 'حساب کاربری و امنیت' : 'ورود به Rayan Digital Market'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="بستن"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {notice}
          </div>
        )}

        {currentSession ? (
          <div className="mt-5 space-y-4">
            <div className="space-y-1 text-sm text-slate-700">
              <p className="font-semibold text-slate-900">{currentSession.user.fullName}</p>
              <p className="font-mono-num text-xs text-slate-500">{currentSession.user.email}</p>
              <p className="text-xs text-slate-600">
                نقش فعال: <span className="font-medium text-slate-900">{currentSession.user.roleCode}</span>
              </p>
            </div>

            {adminClaimStatus && !adminClaimStatus.claimed && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <span>راه‌اندازی اولیه مدیر ارشد پلتفرم</span>
                </div>
                <p className="text-xs leading-relaxed text-slate-600">
                  هنوز مدیر ارشدی برای این فروشگاه ثبت نشده است. می‌توانید این حساب را به‌عنوان مدیر ارشد کل ثبت کنید.
                </p>
                {adminClaimStatus.requiresPasscode && (
                  <input
                    type="password"
                    value={bootstrapPasscode}
                    onChange={(e) => setBootstrapPasscode(e.target.value)}
                    placeholder="کد راه‌اندازی مدیر (ADMIN_BOOTSTRAP_PASSCODE)"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleClaimSuperAdmin}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  ثبت این حساب به عنوان مدیر ارشد کل
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={async () => {
                await onLogout();
                onClose();
              }}
              className="w-full rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-100"
            >
              خروج از حساب کاربری
            </button>
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                ورود
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                ثبت‌نام
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('reset');
                  setError(null);
                }}
                className={`flex-1 rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'reset' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                بازیابی رمز
              </button>
            </div>

            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">ایمیل</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">رمز عبور</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    dir="ltr"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {loading ? 'در حال ورود...' : 'ورود به حساب'}
                </button>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">نام و نام خانوادگی</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">ایمیل</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">شماره موبایل (اختیاری)</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="09123456789"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">رمز عبور (حداقل ۸ کاراکتر)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    dir="ltr"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {loading ? 'در حال ثبت‌نام...' : 'ایجاد حساب کاربری'}
                </button>
              </form>
            )}

            {mode === 'reset' && (
              <div className="space-y-4">
                <form onSubmit={handleResetRequest} className="space-y-3">
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ایمیل حساب خود را وارد کنید"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    dir="ltr"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-900 hover:bg-slate-100"
                  >
                    درخواست توکن بازیابی
                  </button>
                </form>

                {resetSentToken && (
                  <p className="font-mono-num break-all rounded-md bg-slate-100 p-2 text-xs text-slate-700">
                    توکن محیط توسعه: {resetSentToken}
                  </p>
                )}

                <form onSubmit={handleResetConfirm} className="space-y-3 border-t border-slate-100 pt-3">
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="توکن بازیابی"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    dir="ltr"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="رمز عبور جدید"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    dir="ltr"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    ثبت رمز عبور جدید
                  </button>
                </form>
              </div>
            )}

            <div className="border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={loading}
                onClick={handleGoogleLogin}
                className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                ورود سریع با حساب گوگل (Google OAuth)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
