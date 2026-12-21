import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest, ApiClientError } from '../lib/api.ts';

type FxRate = { id: number; baseCurrencyCode: string; quoteCurrencyCode: string; rate: string; source: string; observedAt: string; createdAt: string };

export function ManualFxRatePanel({ canManage }: { canManage: boolean }) {
  const [rates, setRates] = useState<FxRate[]>([]);
  const [rate, setRate] = useState('');
  const [source, setSource] = useState('');
  const [observedAt, setObservedAt] = useState(() => new Date().toISOString().slice(0, 16));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const result = await apiRequest<{ rates: FxRate[] }>('/ledger/accounting/fx-rates');
      setRates(result.rates);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'خطا در دریافت تاریخچه نرخ ارز.');
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManage) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await apiRequest('/ledger/accounting/fx-rates', {
        method: 'POST',
        body: JSON.stringify({ rate: rate.trim(), source: source.trim(), observedAt: new Date(observedAt).toISOString() }),
      });
      setRate(''); setSource('');
      setNotice('نرخ تبدیل USD به IRR ثبت شد.');
      await reload();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'ثبت نرخ تبدیل انجام نشد.');
    } finally { setBusy(false); }
  };

  return (
    <section className='space-y-4 rounded-xl border border-slate-200 bg-white p-5'>
      <div>
        <h3 className='text-base font-bold text-slate-900'>مدیریت دستی نرخ تبدیل ارز</h3>
        <p className='mt-1 text-xs leading-6 text-slate-500'>نرخ به‌صورت «۱ دلار = چند ریال» ثبت می‌شود. منبع و زمان مشاهده ذخیره می‌شوند؛ نرخ جدید اسناد قبلی را تغییر نمی‌دهد.</p>
      </div>
      {error && <p className='rounded-lg bg-red-50 p-3 text-xs text-red-700'>{error}</p>}
      {notice && <p className='rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800'>{notice}</p>}
      {canManage ? (
        <form onSubmit={submit} className='grid gap-3 sm:grid-cols-2'>
          <label className='space-y-1 text-xs text-slate-700'>نرخ (۱ USD به IRR)
            <input required inputMode='decimal' dir='ltr' value={rate} onChange={(e) => setRate(e.target.value)} placeholder='مثلاً 650000' className='w-full rounded-lg border border-slate-300 px-3 py-2.5 text-left font-mono-num' />
          </label>
          <label className='space-y-1 text-xs text-slate-700'>منبع نرخ
            <input required minLength={3} maxLength={160} value={source} onChange={(e) => setSource(e.target.value)} placeholder='نام منبع یا مرجع نرخ' className='w-full rounded-lg border border-slate-300 px-3 py-2.5' />
          </label>
          <label className='space-y-1 text-xs text-slate-700'>زمان مشاهده نرخ
            <input required type='datetime-local' value={observedAt} onChange={(e) => setObservedAt(e.target.value)} className='w-full rounded-lg border border-slate-300 px-3 py-2.5' />
          </label>
          <div className='flex items-end'><button type='submit' disabled={busy || !rate.trim() || source.trim().length < 3} className='w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50'>{busy ? 'در حال ثبت…' : 'ثبت نرخ جدید'}</button></div>
        </form>
      ) : <p className='text-xs text-slate-500'>برای ثبت یا تغییر نرخ، مجوز مدیریت نرخ ارز لازم است.</p>}
      <div className='overflow-x-auto'>
        <table className='w-full text-right text-xs'>
          <thead className='border-b border-slate-200 text-slate-500'><tr><th className='py-2 pl-3'>نرخ (IRR / USD)</th><th className='py-2 pl-3'>منبع</th><th className='py-2'>زمان مشاهده</th></tr></thead>
          <tbody className='divide-y divide-slate-100'>
            {rates.map((item) => <tr key={item.id}><td className='py-2 pl-3 font-mono-num font-semibold' dir='ltr'>{item.rate}</td><td className='py-2 pl-3'>{item.source}</td><td className='py-2 font-mono-num' dir='ltr'>{new Date(item.observedAt).toLocaleString()}</td></tr>)}
            {rates.length === 0 && <tr><td colSpan={3} className='py-4 text-center text-slate-500'>هنوز نرخ تبدیلی ثبت نشده است؛ قیمت دلاری معادل تا ثبت نرخ معتبر محاسبه نمی‌شود.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}