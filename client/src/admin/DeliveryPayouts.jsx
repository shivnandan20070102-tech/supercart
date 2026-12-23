import React, { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import {
  adminListDeliveryCashApi,
  adminListWithdrawalsApi,
  adminProcessWithdrawalApi,
  adminRecordCashDepositApi,
} from '../services/api';

const inputClass = 'w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500';

const badgeClass = (status) => {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'bg-emerald-950 text-emerald-300';
  if (s === 'rejected') return 'bg-rose-950 text-rose-300';
  return 'bg-amber-950 text-amber-300';
};

const formatDate = (value) => {
  if (!value) return 'Date unavailable';
  try { return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); }
  catch { return String(value); }
};

const DeliveryPayouts = () => {
  const [tab, setTab] = useState('withdrawals');
  const [withdrawals, setWithdrawals] = useState([]);
  const [cashPartners, setCashPartners] = useState([]);
  const [loadingW, setLoadingW] = useState(true);
  const [loadingC, setLoadingC] = useState(true);
  const [notice, setNotice] = useState({ type: '', text: '' });
  const [utrDraft, setUtrDraft] = useState({});
  const [noteDraft, setNoteDraft] = useState({});
  const [processingId, setProcessingId] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [depositPartner, setDepositPartner] = useState(null);
  const [depositAmount, setDepositAmount] = useState('');
  const [depositNote, setDepositNote] = useState('');
  const [recording, setRecording] = useState(false);

  const notify = (type, text) => setNotice({ type, text });

  const loadWithdrawals = async () => {
    setLoadingW(true);
    try {
      const data = await adminListWithdrawalsApi();
      setWithdrawals(data.data || []);
    } catch (e) { notify('error', e.message); }
    finally { setLoadingW(false); }
  };

  const loadCash = async () => {
    setLoadingC(true);
    try {
      const data = await adminListDeliveryCashApi();
      setCashPartners(data.data || []);
    } catch (e) { notify('error', e.message); }
    finally { setLoadingC(false); }
  };

  useEffect(() => {
    loadWithdrawals();
    loadCash();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pending = withdrawals.filter((w) => String(w.status || '').toLowerCase() === 'pending');
  const history = withdrawals.filter((w) => String(w.status || '').toLowerCase() !== 'pending');

  const copyUpi = async (text, id) => {
    try {
      await navigator.clipboard.writeText(text || '');
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch { /* ignore */ }
  };

  const processWithdrawal = async (id, action) => {
    if (action === 'paid' && (utrDraft[id] || '').trim().length < 6) {
      notify('error', 'UTR / transaction id is required (min 6 chars).');
      return;
    }
    setProcessingId(id);
    try {
      const body = { action };
      if (action === 'paid') body.utr = (utrDraft[id] || '').trim();
      else body.note = (noteDraft[id] || '').trim() || undefined;
      const res = await adminProcessWithdrawalApi(id, body);
      notify('success', res.message || (action === 'paid' ? 'Marked paid.' : 'Rejected.'));
      setUtrDraft((d) => { const n = { ...d }; delete n[id]; return n; });
      setNoteDraft((d) => { const n = { ...d }; delete n[id]; return n; });
      await loadWithdrawals();
    } catch (e) { notify('error', e.message); }
    finally { setProcessingId(null); }
  };

  const openDeposit = (partner) => {
    setDepositPartner(partner);
    setDepositAmount('');
    setDepositNote('');
  };

  const submitDeposit = async (e) => {
    e.preventDefault();
    const amount = Number(depositAmount);
    if (!Number.isFinite(amount) || amount <= 0) { notify('error', 'Enter a valid amount.'); return; }
    setRecording(true);
    try {
      const res = await adminRecordCashDepositApi({
        partner_id: depositPartner.partner_id,
        amount,
        note: depositNote.trim() || undefined,
      });
      notify('success', res.message || 'Cash deposit recorded.');
      setDepositPartner(null);
      await loadCash();
    } catch (e) { notify('error', e.message); }
    finally { setRecording(false); }
  };

  return (
    <div>
      {notice.text && (
        <div className={`mb-5 rounded-xl p-3 text-sm font-bold ${notice.type === 'error' ? 'bg-rose-950 text-rose-300' : 'bg-emerald-950 text-emerald-300'}`}>
          {notice.text}
        </div>
      )}
      <div className="mb-6 flex max-w-md gap-2 rounded-2xl bg-slate-900 p-1">
        <button type="button" onClick={() => setTab('withdrawals')} className={`flex-1 rounded-xl py-2.5 text-xs font-black ${tab === 'withdrawals' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>
          Withdrawal requests <span className="ml-1 rounded-full bg-slate-800 px-2">{pending.length}</span>
        </button>
        <button type="button" onClick={() => setTab('cod')} className={`flex-1 rounded-xl py-2.5 text-xs font-black ${tab === 'cod' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}>
          COD cash
        </button>
      </div>

      {tab === 'withdrawals' ? (
        <div className="space-y-6">
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="font-black text-white">Pending requests</h2>
            <p className="mt-1 text-xs text-slate-400">Requests queued for payout. Mark paid with UTR, or reject with a note.</p>
            {loadingW ? (
              <p className="mt-4 text-sm text-slate-500">Loading...</p>
            ) : pending.length === 0 ? (
              <div className="mt-4 rounded-xl bg-slate-800 p-8 text-center text-sm text-slate-400">No pending withdrawal requests.</div>
            ) : (
              <div className="mt-4 space-y-4">
                {pending.map((w) => (
                  <article key={w.id} className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-black text-white">{w.partner_name || 'Partner'}</p>
                        <p className="text-xs text-slate-400">{w.partner_phone || 'No phone'} · {formatDate(w.requested_at)}</p>
                        <p className="mt-2 text-2xl font-black text-emerald-300">₹{Number(w.amount || 0).toFixed(2)}</p>
                        <div className="mt-2 flex items-center gap-2">
                          <span className="rounded-lg bg-slate-800 px-2.5 py-1 font-mono text-[11px] text-slate-300">{w.upi_id}</span>
                          <button type="button" onClick={() => copyUpi(w.upi_id, w.id)} className="rounded-lg bg-slate-800 p-1.5 text-xs" title="Copy UPI ID" aria-label="Copy UPI ID">
                            {copiedId === w.id ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${badgeClass(w.status)}`}>{w.status}</span>
                    </div>
                    <div className="mt-4 grid gap-3 border-t border-slate-800 pt-4 sm:grid-cols-2">
                      <div>
                        <label className="text-[11px] font-bold text-slate-400">UTR / transaction id (min 6 chars)</label>
                        <div className="mt-1.5 flex gap-2">
                          <input value={utrDraft[w.id] || ''} onChange={(e) => setUtrDraft((d) => ({ ...d, [w.id]: e.target.value }))} placeholder="UTR123456" className={inputClass} />
                          <button type="button" disabled={processingId === w.id} onClick={() => processWithdrawal(w.id, 'paid')} className="shrink-0 rounded-xl bg-emerald-500 px-4 text-xs font-black text-slate-950 disabled:opacity-60">
                            {processingId === w.id ? '…' : 'Mark paid'}
                          </button>
                        </div>
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-slate-400">Rejection note</label>
                        <div className="mt-1.5 flex gap-2">
                          <input value={noteDraft[w.id] || ''} onChange={(e) => setNoteDraft((d) => ({ ...d, [w.id]: e.target.value }))} placeholder="Optional note" className={inputClass} />
                          <button type="button" disabled={processingId === w.id} onClick={() => processWithdrawal(w.id, 'rejected')} className="shrink-0 rounded-xl bg-rose-600 px-4 text-xs font-black text-white disabled:opacity-60">
                            {processingId === w.id ? '…' : 'Reject'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="font-black text-white">Paid / Rejected history</h2>
            {history.length === 0 ? (
              <div className="mt-4 rounded-xl bg-slate-800 p-8 text-center text-sm text-slate-400">No processed withdrawals yet.</div>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="p-3">Partner</th>
                      <th className="p-3">Amount</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">UTR</th>
                      <th className="p-3">Note</th>
                      <th className="p-3">Processed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {history.map((w) => (
                      <tr key={w.id}>
                        <td className="p-3"><p className="font-bold text-white">{w.partner_name || 'Partner'}</p><p className="text-xs text-slate-500">{w.partner_phone || ''}</p></td>
                        <td className="p-3 font-black text-emerald-300">₹{Number(w.amount || 0).toFixed(2)}</td>
                        <td className="p-3"><span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${badgeClass(w.status)}`}>{w.status}</span></td>
                        <td className="p-3 font-mono text-xs text-slate-300">{w.utr || '—'}</td>
                        <td className="p-3 text-xs text-slate-400">{w.admin_note || '—'}</td>
                        <td className="p-3 text-xs text-slate-400">{formatDate(w.processed_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="font-black text-white">COD cash pending per partner</h2>
          <p className="mt-1 text-xs text-slate-400">Higher pending shown first. Record cash received from a partner.</p>
          {loadingC ? (
            <p className="mt-4 text-sm text-slate-500">Loading...</p>
          ) : cashPartners.length === 0 ? (
            <div className="mt-4 rounded-xl bg-slate-800 p-8 text-center text-sm text-slate-400">No delivery partners found.</div>
          ) : (
            <div className="mt-4 space-y-3">
              {cashPartners.map((p) => (
                <article key={p.partner_id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950 p-4">
                  <div>
                    <p className="font-black text-white">{p.partner_name || 'Partner'}</p>
                    <p className="text-xs text-slate-400">{p.partner_phone || 'No phone'}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">COD pending</p>
                      <p className="text-xl font-black text-amber-300">₹{Number(p.wallet?.cod_pending || 0).toFixed(2)}</p>
                    </div>
                    <button type="button" onClick={() => openDeposit(p)} className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-black text-slate-950">Cash received</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {depositPartner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !recording) setDepositPartner(null); }}>
          <form onSubmit={submitDeposit} className="w-full max-w-md rounded-2xl bg-slate-900 p-6">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-white">Receive cash from {depositPartner.partner_name || 'partner'}</h3>
              <button type="button" onClick={() => { if (!recording) setDepositPartner(null); }} className="text-slate-400 hover:text-white"><X className="h-5 w-5" /></button>
            </div>
            <p className="mt-1 text-xs text-slate-400">Pending: ₹{Number(depositPartner.wallet?.cod_pending || 0).toFixed(2)}</p>
            <label className="mt-4 block text-xs font-bold text-slate-400">Amount *
              <input type="number" min="1" required autoFocus value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="0" className={`${inputClass} mt-1.5`} />
            </label>
            <label className="mt-3 block text-xs font-bold text-slate-400">Note (optional)
              <input value={depositNote} onChange={(e) => setDepositNote(e.target.value)} placeholder="e.g. cash handed at store" className={`${inputClass} mt-1.5`} />
            </label>
            <button type="submit" disabled={recording} className="mt-5 w-full rounded-xl bg-emerald-500 p-3 font-black text-slate-950 disabled:opacity-60">
              {recording ? 'Recording…' : 'Confirm deposit'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

export default DeliveryPayouts;
