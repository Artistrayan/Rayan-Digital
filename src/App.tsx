import { useCallback, useEffect, useState } from 'react';
import { Bell, Menu, ShoppingBag, User, X } from 'lucide-react';
import { AdminPortalView } from './components/AdminPortalView.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { NotificationsModal } from './components/NotificationsModal.tsx';
import { CartDrawer, OrdersView } from './components/OrdersCartDrawer.tsx';
import { SellerPortalView } from './components/SellerPortalView.tsx';
import { StorefrontView } from './components/StorefrontView.tsx';
import { MarketplaceRulesView } from './components/MarketplaceRulesView.tsx';
import { apiRequest, clearAuthTokens, setAuthTokens, type AuthSessionState } from './lib/api.ts';
import { logOutFirebase } from './lib/firebase.ts';

type ActiveTab = 'store' | 'orders' | 'seller' | 'admin' | 'rules';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('store');
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [cartCount, setCartCount] = useState(0);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const refreshCartCount = useCallback(async (hasSession: boolean) => {
    if (!hasSession) {
      setCartCount(0);
      return;
    }
    try {
      const res = await apiRequest<{ items: Array<{ quantity: number }> }>('/cart');
      setCartCount(res.items.reduce((sum, i) => sum + i.quantity, 0));
    } catch {
      setCartCount(0);
    }
  }, []);

  const refreshUnreadNotifications = useCallback(async (hasSession: boolean) => {
    if (!hasSession) {
      setUnreadNotifications(0);
      return;
    }
    try {
      const res = await apiRequest<{ unreadCount: number }>('/notifications?limit=20');
      setUnreadNotifications(res.unreadCount);
    } catch {
      setUnreadNotifications(0);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyToken = params.get('verifyEmailToken');
    if (verifyToken) {
      apiRequest<{ verified: boolean }>('/notifications/email-verification/confirm', {
        method: 'POST',
        body: JSON.stringify({ token: verifyToken }),
      })
        .then(() => {
          setBannerMessage('ایمیل حساب کاربری شما با موفقیت تأیید شد.');
          window.history.replaceState({}, '', window.location.pathname);
        })
        .catch(() => {
          setBannerMessage('لینک تأیید ایمیل نامعتبر یا منقضی شده است.');
        });
    }

    apiRequest<AuthSessionState>('/auth/me')
      .then((data) => {
        setAuthTokens(data.csrfToken || null);
        setSession(data);
        refreshCartCount(true);
        refreshUnreadNotifications(true);
      })
      .catch(() => {
        setSession(null);
      });
  }, [refreshCartCount, refreshUnreadNotifications]);

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore if already expired
    }
    try {
      await logOutFirebase();
    } catch {
      // ignore
    }
    clearAuthTokens();
    setSession(null);
    setCartCount(0);
    setUnreadNotifications(0);
    setActiveTab('store');
  };

  const selectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-slate-900">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-6 py-4">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-100 md:hidden"
              aria-label="منو"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <button
              type="button"
              onClick={() => selectTab('store')}
              className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              Rayan Digital Market
            </button>
          </div>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <button type="button" onClick={() => selectTab('store')} className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${activeTab === 'store' ? 'text-slate-900 underline underline-offset-8' : ''}`}>
              فروشگاه
            </button>
            <button type="button" onClick={() => selectTab('orders')} className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${activeTab === 'orders' ? 'text-slate-900 underline underline-offset-8' : ''}`}>
              سفارش‌ها
            </button>
            <button type="button" onClick={() => selectTab('seller')} className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${activeTab === 'seller' ? 'text-slate-900 underline underline-offset-8' : ''}`}>
              پنل فروشندگان
            </button>
            <button type="button" onClick={() => selectTab('rules')} className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${activeTab === 'rules' ? 'text-slate-900 underline underline-offset-8' : ''}`}>
              قوانین بازار
            </button>
            <button type="button" onClick={() => selectTab('admin')} className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${activeTab === 'admin' ? 'text-slate-900 underline underline-offset-8' : ''}`}>
              مدیریت
            </button>
            <button type="button" onClick={() => setCartDrawerOpen(true)} className="flex items-center gap-1.5 transition-colors hover:text-slate-900 whitespace-nowrap shrink-0">
              <ShoppingBag className="h-4 w-4" />
              <span>سبد ({cartCount.toLocaleString('fa-IR')})</span>
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {session && (
              <button
                type="button"
                onClick={() => setNotificationsOpen(true)}
                className="relative rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50"
                aria-label="اعلان‌ها"
              >
                <Bell className="h-4 w-4" />
                {unreadNotifications > 0 && (
                  <span className="font-mono-num absolute -top-1 -left-1 h-4 min-w-4 rounded-full bg-slate-900 px-1 text-center text-[10px] leading-4 text-white">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <User className="h-3.5 w-3.5" />
              <span>{session ? session.user.fullName : 'ورود / ثبت‌نام'}</span>
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-slate-100 bg-white px-6 py-3 md:hidden">
            <div className="flex flex-col gap-3 text-sm font-medium text-slate-700">
              <button type="button" onClick={() => selectTab('store')} className="text-right">فروشگاه</button>
              <button type="button" onClick={() => selectTab('orders')} className="text-right">سفارش‌ها</button>
              <button type="button" onClick={() => selectTab('seller')} className="text-right">پنل فروشندگان</button>
              <button type="button" onClick={() => selectTab('rules')} className="text-right">قوانین بازار</button>
              <button type="button" onClick={() => selectTab('admin')} className="text-right">مدیریت</button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setCartDrawerOpen(true);
                }}
                className="text-right"
              >
                سبد خرید ({cartCount.toLocaleString('fa-IR')})
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-6 py-10 space-y-6">
        {bannerMessage && (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-800">
            <span>{bannerMessage}</span>
            <button type="button" onClick={() => setBannerMessage(null)} className="text-slate-500 hover:text-slate-900">بستن</button>
          </div>
        )}

        {activeTab === 'store' && (
          <StorefrontView
            session={session}
            onRequireAuth={() => setAuthModalOpen(true)}
            onCartUpdated={() => refreshCartCount(Boolean(session))}
          />
        )}
        {activeTab === 'orders' && (
          <OrdersView session={session} onRequireAuth={() => setAuthModalOpen(true)} />
        )}
        {activeTab === 'seller' && (
          <SellerPortalView session={session} onRequireAuth={() => setAuthModalOpen(true)} />
        )}
        {activeTab === 'admin' && <AdminPortalView session={session} />}
        {activeTab === 'rules' && <MarketplaceRulesView />}
      </main>

      <footer className="mt-16 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-xs text-slate-500">
          <span>Rayan Digital Market — هسته بازار محصولات دیجیتال</span>
          <button type="button" onClick={() => selectTab('rules')} className="hover:text-slate-900">قوانین خرید، فروش و رسیدگی به اختلافات</button>
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="hover:text-slate-900">
            مستندات OpenAPI (/api/v1/openapi.json)
          </a>
        </div>
      </footer>

      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        currentSession={session}
        onAuthenticated={(newSession) => {
          setSession(newSession);
          refreshCartCount(true);
          refreshUnreadNotifications(true);
        }}
        onLogout={handleLogout}
      />

      <NotificationsModal
        isOpen={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        session={session}
        onUnreadCountChange={setUnreadNotifications}
      />

      <CartDrawer
        session={session}
        cartDrawerOpen={cartDrawerOpen}
        onCloseCart={() => setCartDrawerOpen(false)}
        onCartChanged={() => refreshCartCount(Boolean(session))}
        onRequireAuth={() => {
          setCartDrawerOpen(false);
          setAuthModalOpen(true);
        }}
      />
    </div>
  );
}
