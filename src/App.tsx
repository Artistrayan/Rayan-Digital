import { useCallback, useEffect, useState } from 'react';
import { ShoppingBag, User } from 'lucide-react';
import { AdminPortalView } from './components/AdminPortalView.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { CartDrawer, OrdersView } from './components/OrdersCartDrawer.tsx';
import { SellerPortalView } from './components/SellerPortalView.tsx';
import { StorefrontView } from './components/StorefrontView.tsx';
import { apiRequest, clearAuthTokens, setAuthTokens, type AuthSessionState } from './lib/api.ts';
import { logOutFirebase } from './lib/firebase.ts';

type ActiveTab = 'store' | 'orders' | 'seller' | 'admin';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('store');
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [cartCount, setCartCount] = useState(0);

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

  useEffect(() => {
    apiRequest<AuthSessionState>('/auth/me')
      .then((data) => {
        setAuthTokens(data.csrfToken || null);
        setSession(data);
        refreshCartCount(true);
      })
      .catch(() => {
        setSession(null);
      });
  }, [refreshCartCount]);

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
    setActiveTab('store');
  };

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-slate-900">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-4">
          <button
            type="button"
            onClick={() => setActiveTab('store')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Rayan Digital Market
          </button>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <button
              type="button"
              onClick={() => setActiveTab('store')}
              className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${
                activeTab === 'store' ? 'text-slate-900 underline underline-offset-8' : ''
              }`}
            >
              فروشگاه
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${
                activeTab === 'orders' ? 'text-slate-900 underline underline-offset-8' : ''
              }`}
            >
              سفارش‌ها
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('seller')}
              className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${
                activeTab === 'seller' ? 'text-slate-900 underline underline-offset-8' : ''
              }`}
            >
              پنل فروشندگان
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className={`transition-colors hover:text-slate-900 whitespace-nowrap shrink-0 ${
                activeTab === 'admin' ? 'text-slate-900 underline underline-offset-8' : ''
              }`}
            >
              مدیریت
            </button>
            <button
              type="button"
              onClick={() => setCartDrawerOpen(true)}
              className="flex items-center gap-1.5 transition-colors hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="h-4 w-4" />
              <span>سبد خرید ({cartCount.toLocaleString('fa-IR')})</span>
            </button>
          </nav>

          <div className="shrink-0">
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
      </header>

      <main className="mx-auto max-w-7xl px-6 py-10">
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
      </main>

      <footer className="mt-16 border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-6 text-xs text-slate-500">
          <span>Rayan Digital Market — هسته بازار محصولات دیجیتال</span>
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
        }}
        onLogout={handleLogout}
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
