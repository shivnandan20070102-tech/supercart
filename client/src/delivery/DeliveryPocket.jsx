import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarDays, CircleDollarSign, Wallet } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../config/supabase';
import { getDeliveryWalletApi, requestWithdrawalApi, saveDeliveryUpiApi } from '../services/api';

const startOf = (period) => {
  const date = new Date();
  if (period === 'week') date.setDate(date.getDate() - 6);
  if (period === 'month') date.setDate(1);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
};

const DeliveryPocket = () => {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [period, setPeriod] = useState('today');
  const [earnings, setEarnings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [wallet, setWallet] = useState(null);
  const [withdrawals, setWithdrawals] = useState([]);
  const [upiId, setUpiId] = useState('');
  const [savingUpi, setSavingUpi] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [walletMsg, setWalletMsg] = useState('');
  const [walletError, setWalletError] = useState('');
  const [withdrawError, setWithdrawError] = useState('');
  const [loadingWallet, setLoadingWallet] = useState(true);

  const istNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const isWithdrawDay = istNow.getDay() === 1 || istNow.getDay() === 3;

  const formatDateTime = (value) => {
    if (!value) return '';
    try { return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); }
    catch { return String(value); }
  };

  const loadWallet = async () => {
    setLoadingWallet(true);
    setWalletError('');
    try {
      const data = await getDeliveryWalletApi();
      setWallet(data.wallet || {});
      setWithdrawals(data.withdrawals || []);
      setUpiId((prev) => prev || data.upi_id || '');
    } catch (e) {
      setWalletError(e.message);
    } finally {
      setLoadingWallet(false);
    }
  };

  const saveUpi = async () => {
    if (!/^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9]{2,32}$/.test(upiId.trim())) {
      setWalletError('Invalid UPI ID. Use format name@bank.');
      return;
    }
    setSavingUpi(true); setWalletError(''); setWalletMsg('');
    try {
      const res = await saveDeliveryUpiApi(upiId.trim());
      setWalletMsg(res.message || 'UPI ID saved.');
    } catch (e) { setWalletError(e.message); }
    finally { setSavingUpi(false); }
  };

  const submitWithdraw = async () => {
    const amount = Number(withdrawAmount);
    if (!Number.isFinite(amount) || amount <= 0) { setWithdrawError('Enter a valid amount.'); return; }
    if (amount < 100) { setWithdrawError('Minimum withdrawal is Rs 100.'); return; }
    setWithdrawing(true); setWalletError(''); setWalletMsg(''); setWithdrawError('');
    try {
      const res = await requestWithdrawalApi(amount);
      setWalletMsg(res.message || 'Withdrawal requested.');
      setWithdrawAmount('');
      await loadWallet();
    } catch (e) { setWithdrawError(e.message); }
    finally { setWithdrawing(false); }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: { user: current } } = await supabase.auth.getUser();
      if (!current) {
        navigate('/delivery/login', { replace: true });
        return;
      }
      const { data } = await supabase.from('delivery_earnings').select('order_id,fee,tip,created_at').eq('partner_id', current.id).gte('created_at', startOf(period)).order('created_at', { ascending: false });
      if (active) {
        setUser(current);
        setEarnings(data || []);
        setLoading(false);
      }
      loadWallet();
    })();
    return () => { active = false; };
  }, [navigate, period]);

  const totals = useMemo(() => (earnings || []).reduce((result, row) => ({
    fee: result.fee + Number(row.fee || 0),
    tip: result.tip + Number(row.tip || 0),
  }), { fee: 0, tip: 0 }), [earnings]);

  return (
    <main className="min-h-screen bg-slate-950 px-4 pb-24 pt-4 text-white">
      <header className="mx-auto flex max-w-3xl items-center gap-3">
        <button type="button" onClick={() => navigate('/delivery/dashboard')} className="rounded-full p-2 hover:bg-slate-800" aria-label="Back"><ArrowLeft /></button>
        <div><p className="text-xs font-black uppercase tracking-widest text-emerald-400">Pocket</p><h1 className="text-2xl font-black">Your earnings</h1></div>
      </header>
      <section className="mx-auto mt-5 max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-black"><Wallet className="text-emerald-400" /> Wallet</h2>
          <span className="rounded-full bg-slate-800 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Payouts</span>
        </div>
        {walletError && <p className="mt-3 rounded-xl bg-rose-950 p-2.5 text-xs font-bold text-rose-300">{walletError}</p>}
        {walletMsg && <p className="mt-3 rounded-xl bg-emerald-950 p-2.5 text-xs font-bold text-emerald-300">{walletMsg}</p>}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Earned</p>
            <p className="mt-2 text-xl font-black text-white">₹{(wallet?.earned ?? 0).toFixed(2)}</p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Withdrawn</p>
            <p className="mt-2 text-xl font-black text-white">₹{(wallet?.withdrawn ?? 0).toFixed(2)}</p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">COD cash to deposit</p>
            <p className="mt-2 text-xl font-black text-amber-300">₹{(wallet?.cod_pending ?? 0).toFixed(2)}</p>
          </div>
          <div className="rounded-2xl bg-emerald-500 p-4 text-slate-950">
            <p className="text-[10px] font-black uppercase tracking-wider opacity-70">Available to withdraw</p>
            <p className="mt-2 text-2xl font-black">₹{(wallet?.available ?? 0).toFixed(2)}</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-slate-800 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">UPI ID (for payout)</p>
            <div className="mt-2 flex gap-2">
              <input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="name@bank" className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500" />
              <button type="button" disabled={savingUpi} onClick={saveUpi} className="rounded-xl bg-emerald-500 px-4 text-xs font-black text-slate-950 disabled:opacity-60">{savingUpi ? '…' : 'Save'}</button>
            </div>
          </div>
          <div className="rounded-xl bg-slate-800 p-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Withdraw</p>
            <div className="mt-2 flex gap-2">
              <input type="number" min="100" inputMode="decimal" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Min ₹100" className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500" />
              <button type="button" disabled={withdrawing || !isWithdrawDay} onClick={submitWithdraw} className="rounded-xl bg-emerald-500 px-4 text-xs font-black text-slate-950 disabled:cursor-not-allowed disabled:opacity-50">{withdrawing ? '…' : 'Withdraw'}</button>
            </div>
            {!isWithdrawDay && <p className="mt-2 text-[11px] font-bold text-amber-300">Withdrawals Monday & Wednesday ko khulte hain</p>}
            {withdrawError && <p className="mt-2 text-[11px] font-bold text-rose-300">{withdrawError}</p>}
          </div>
        </div>
        <div className="mt-4">
          <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">Withdrawal history</h3>
          {loadingWallet ? <p className="mt-2 text-xs text-slate-500">Loading wallet...</p> : withdrawals.length === 0 ? <p className="mt-2 text-xs text-slate-500">No withdrawals yet.</p> : (
            <ul className="mt-2 divide-y divide-slate-800">
              {withdrawals.map((wd) => (
                <li key={wd.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                  <div>
                    <p className="font-black text-white">₹{Number(wd.amount || 0).toFixed(2)}</p>
                    <p className="text-[10px] text-slate-500">{formatDateTime(wd.requested_at)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {String(wd.status || '').toLowerCase() === 'paid' && wd.utr && <span className="text-[10px] font-bold text-emerald-300">UTR: {wd.utr}</span>}
                    <span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${String(wd.status || '').toLowerCase() === 'paid' ? 'bg-emerald-950 text-emerald-300' : String(wd.status || '').toLowerCase() === 'rejected' ? 'bg-rose-950 text-rose-300' : 'bg-amber-950 text-amber-300'}`}>{wd.status}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <div className="mx-auto mt-5 flex max-w-3xl gap-2 rounded-2xl bg-slate-900 p-1">
        {['today', 'week', 'month'].map((value) => <button key={value} type="button" onClick={() => setPeriod(value)} className={`flex-1 rounded-xl py-2 text-xs font-black capitalize ${period === value ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>{value}</button>)}
      </div>
      <section className="mx-auto mt-4 max-w-3xl">
        <div className="rounded-2xl bg-emerald-500 p-4 text-slate-950"><CircleDollarSign /><p className="mt-4 text-3xl font-black">₹{(totals.fee + totals.tip).toFixed(2)}</p><p className="text-xs font-bold">Total earnings</p></div>
      </section>
      <section className="mx-auto mt-4 max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="flex items-center justify-between"><h2 className="font-black">Breakdown</h2><CalendarDays className="text-emerald-400" /></div>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm"><p className="rounded-xl bg-slate-800 p-3 text-slate-300">Delivery fees <b className="float-right text-white">₹{totals.fee.toFixed(2)}</b></p><p className="rounded-xl bg-slate-800 p-3 text-slate-300">Tips <b className="float-right text-white">₹{totals.tip.toFixed(2)}</b></p></div>
        {loading ? <p className="mt-4 text-sm text-slate-500">Loading earnings...</p> : earnings.length === 0 ? <p className="mt-4 text-sm text-slate-500">No earnings for this period.</p> : earnings.map((row) => <div key={row.order_id} className="mt-3 flex justify-between border-t border-slate-800 pt-3 text-sm"><span>Order #{row.order_id}</span><b>₹{(Number(row.fee || 0) + Number(row.tip || 0)).toFixed(2)}</b></div>)}
      </section>
      <DeliveryBottomNav active="pocket" />
    </main>
  );
};

export const DeliveryBottomNav = ({ active }) => {
  const navigate = useNavigate();
  const tabs = [['home', 'Home', '/delivery/dashboard'], ['pocket', 'Pocket', '/delivery/pocket'], ['orders', 'Orders', '/delivery/dashboard#orders'], ['profile', 'Profile', '/delivery/profile']];
  return <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-800 bg-slate-950/95 px-2 py-2 backdrop-blur"><div className="mx-auto grid max-w-3xl grid-cols-4 gap-1">{tabs.map(([key, label, path]) => <button key={key} type="button" onClick={() => navigate(path)} className={`rounded-xl py-2 text-[11px] font-black ${active === key ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>{label}</button>)}</div></nav>;
};

export default DeliveryPocket;
