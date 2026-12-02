import { useEffect, useState } from 'react';
import { ArrowLeft, Clock, Mail, MapPin, Phone, Store, User, LogOut } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../config/supabase';

const formatTimeShort = (t) => {
  if (!t) return '';
  const [h, m] = String(t).split(':').map((n) => Number(n));
  if (h == null || Number.isNaN(h)) return String(t);
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m ?? 0).padStart(2, '0')} ${ap}`;
};

export default function StoreProfile() {
  const navigate = useNavigate();
  const [manager, setManager] = useState(null);
  const [stores, setStores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
          navigate('/store/login', { replace: true });
          return;
        }
        let profile = null;
        try {
          const res = await supabase.from('users').select('role,name,email,phone').eq('id', user.id).maybeSingle();
          profile = res.data;
        } catch {
          const res = await supabase.from('users').select('role,name').eq('id', user.id).maybeSingle();
          profile = res.data;
        }
        if (String(profile?.role || '').toLowerCase() !== 'store_manager') {
          navigate('/store/login', { replace: true });
          return;
        }
        const { data: links, error: linkError } = await supabase
          .from('store_staff')
          .select('store_id')
          .eq('user_id', user.id);
        if (linkError) throw new Error('store_staff table not found.');
        const ids = [...new Set((links || []).map((r) => Number(r.store_id)).filter((n) => !Number.isNaN(n)))];
        let storeRows = [];
        if (ids.length > 0) {
          const { data } = await supabase.from('stores').select('*').in('id', ids);
          storeRows = data || [];
        }
        if (mounted) {
          setManager({
            id: user.id,
            name: profile?.name || 'Store Manager',
            email: profile?.email || user.email || '',
            phone: profile?.phone || '',
          });
          setStores(storeRows);
          setLoading(false);
        }
      } catch (e) {
        if (mounted) {
          setError(e.message || 'Could not load profile.');
          setLoading(false);
        }
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, [navigate]);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await supabase.auth.signOut();
    } catch {
      /* ignore */
    }
    try {
      localStorage.removeItem('supercart_user');
      localStorage.removeItem('supercart_token');
    } catch {
      /* ignore */
    }
    navigate('/store/login', { replace: true });
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-emerald-300">
        <div className="text-sm font-semibold tracking-[0.2em] uppercase">Loading profile...</div>
      </div>
    );
  }

  const effectiveOpen = (s) => s?.is_open !== false && s?.admin_force_closed !== true && s?.all_stores_closed !== true;

  return (
    <div className="min-h-screen bg-slate-950 pb-24 text-white">
      {/* Sticky header with back */}
      <header className="sticky top-0 z-40 border-b border-slate-800 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Go back"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-slate-200 transition hover:bg-slate-700"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-black leading-tight">My Profile</h1>
            <p className="text-[11px] text-slate-400">Read-only — editing is done by the admin</p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-3 px-4 pt-4">
        {error && (
          <div role="alert" className="rounded-2xl border border-rose-500/40 bg-rose-950 px-4 py-3 text-sm font-bold text-rose-300">
            {error}
          </div>
        )}

        {/* Manager details */}
        <section aria-label="Manager details" className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <div className="mb-3 flex items-center gap-2">
            <User className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-black">Manager</h2>
          </div>
          <div className="space-y-3 text-sm">
            <div>
              <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Name</p>
              <p className="mt-0.5 font-bold text-white">{manager?.name || '—'}</p>
            </div>
            <div>
              <p className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500">
                <Mail className="h-3 w-3" /> Email
              </p>
              <p className="mt-0.5 font-bold text-white">{manager?.email || '—'}</p>
            </div>
            {manager?.phone ? (
              <div>
                <p className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500">
                  <Phone className="h-3 w-3" /> Phone
                </p>
                <p className="mt-0.5 font-bold text-white">{manager.phone}</p>
              </div>
            ) : null}
          </div>
        </section>

        {/* Stores */}
        <section aria-label="Store details" className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <div className="mb-3 flex items-center gap-2">
            <Store className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-black">Store{stores.length > 1 ? 's' : ''}</h2>
            <span className="ml-auto text-xs text-slate-400">{stores.length}</span>
          </div>
          {stores.length === 0 ? (
            <p className="text-xs text-slate-400">No linked store.</p>
          ) : (
            <ul className="space-y-2">
              {stores.map((s) => (
                <li key={s.id} className="rounded-xl bg-slate-800/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-black text-emerald-300">{s.store_name || `Store #${s.id}`}</p>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                        effectiveOpen(s) ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      {effectiveOpen(s) ? 'Open' : 'Closed'}
                    </span>
                  </div>
                  <p className="mt-1.5 flex items-start gap-1 text-xs leading-relaxed text-slate-300">
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    {s.address || 'Address not available'}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-bold text-slate-400">
                    {s.contact_number ? (
                      <span className="flex items-center gap-1">
                        <Phone className="h-3 w-3" /> {s.contact_number}
                      </span>
                    ) : null}
                    {s.opening_time || s.closing_time ? (
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {formatTimeShort(s.opening_time)} – {formatTimeShort(s.closing_time)}
                      </span>
                    ) : null}
                  </div>
                  {s.admin_force_closed ? (
                    <p className="mt-1.5 text-[11px] font-bold text-rose-300">
                      Closed by admin: {s.closed_reason || 'No reason given'}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Sign out */}
        <button
          type="button"
          onClick={() => setConfirmSignOut(true)}
          className="flex w-full items-center justify-center gap-2 rounded-2xl border border-rose-500/40 bg-rose-950 px-4 py-3.5 text-sm font-black text-rose-300 transition hover:bg-rose-900"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </main>

      {confirmSignOut && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5">
            <h3 className="text-base font-black">Sign out?</h3>
            <p className="mt-1.5 text-sm text-slate-400">Kya aap sign out karna chahte ho?</p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmSignOut(false)}
                disabled={signingOut}
                className="flex-1 rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-bold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                disabled={signingOut}
                className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-black text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {signingOut ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
