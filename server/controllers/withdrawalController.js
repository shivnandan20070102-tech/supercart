import { supabase } from '../config/supabase.js';

const UPI_RE = /^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9]{2,32}$/;
const WITHDRAWAL_STATUSES = ['pending', 'paid', 'rejected'];
const DELIVERY_ROLES = ['delivery_partner', 'delivery'];
const WALLET_KEYS = ['earned', 'withdrawn', 'cod_collected', 'cod_deposited', 'cod_pending', 'available'];

// Supabase RPC se { success, message } wrap nikaalo. RPC-returned JSONB me
// success:false aata hai (SQL error nahi), isliye dono cases handle karte hain.
const unwrapRpc = (result) => {
  if (result?.error) {
    return { ok: false, message: result.error.message || 'Request failed.' };
  }
  const data = result?.data;
  if (data && typeof data === 'object' && data.success === false) {
    return { ok: false, message: data.message || 'Request failed.' };
  }
  return { ok: true, data };
};

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const normalizeWallet = (wallet) => {
  const out = {};
  for (const key of WALLET_KEYS) out[key] = num(wallet?.[key]);
  return out;
};

// ---- Partner routes ---------------------------------------------------------

// GET /api/delivery/wallet
export const getWallet = async (req, res) => {
  const uid = String(req.user?.id || '');
  if (!uid) return res.status(401).json({ success: false, message: 'Not authorized' });

  const walletRes = await supabase.rpc('get_delivery_wallet', { p_partner_id: uid });
  const wallet = unwrapRpc(walletRes);
  if (!wallet.ok) {
    return res.status(400).json({ success: false, message: wallet.message });
  }

  const { data: acct } = await supabase
    .from('delivery_payout_accounts')
    .select('upi_id')
    .eq('partner_id', uid)
    .maybeSingle();

  const { data: withdrawals, error: wdError } = await supabase
    .from('delivery_withdrawals')
    .select('*')
    .eq('partner_id', uid)
    .order('requested_at', { ascending: false })
    .limit(20);
  if (wdError) {
    return res.status(400).json({ success: false, message: wdError.message });
  }

  return res.json({
    success: true,
    wallet: normalizeWallet(wallet.data),
    upi_id: acct?.upi_id || null,
    withdrawals: withdrawals || [],
  });
};

// PUT /api/delivery/payout-upi  (body: { upi_id })
export const saveUpi = async (req, res) => {
  const upi_id = String(req.body?.upi_id || '').trim();
  if (!UPI_RE.test(upi_id)) {
    return res.status(400).json({ success: false, message: 'Invalid UPI ID format.' });
  }
  const { error } = await supabase.from('delivery_payout_accounts').upsert(
    { partner_id: req.user.id, upi_id, updated_at: new Date().toISOString() },
    { onConflict: 'partner_id' },
  );
  if (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
  return res.json({ success: true, message: 'UPI ID saved.', upi_id });
};

// POST /api/delivery/withdraw  (body: { amount })
export const requestWithdrawal = async (req, res) => {
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid amount.' });
  }
  const rpcRes = await supabase.rpc('request_delivery_withdrawal', {
    p_partner_id: String(req.user.id),
    p_amount: amount,
  });
  const result = unwrapRpc(rpcRes);
  if (!result.ok) {
    return res.status(400).json({ success: false, message: result.message });
  }
  return res.json({
    success: true,
    message: result.data?.message || 'Withdrawal requested.',
    id: result.data?.id ?? null,
  });
};

// ---- Admin routes -----------------------------------------------------------

const fetchPartnerNames = async (partnerIds) => {
  const ids = [...new Set(partnerIds.filter(Boolean))];
  const map = new Map();
  if (ids.length === 0) return map;
  const { data } = await supabase.from('users').select('id,name,phone').in('id', ids);
  for (const u of data || []) map.set(String(u.id), u);
  return map;
};

// GET /api/admin/withdrawals?status=pending|paid|rejected
export const adminListWithdrawals = async (req, res) => {
  const status = String(req.query.status || '').trim().toLowerCase();
  let query = supabase.from('delivery_withdrawals').select('*');
  if (WITHDRAWAL_STATUSES.includes(status)) query = query.eq('status', status);
  const { data, error } = await query
    .order('requested_at', { ascending: false })
    .limit(200);
  if (error) {
    return res.status(400).json({ success: false, message: error.message });
  }

  const names = await fetchPartnerNames((data || []).map((r) => r.partner_id));
  const rows = (data || []).map((row) => ({
    ...row,
    partner_name: names.get(String(row.partner_id))?.name || null,
    partner_phone: names.get(String(row.partner_id))?.phone || null,
  }));
  return res.json({ success: true, data: rows });
};

// POST /api/admin/withdrawals/:id/process  (body: { action, utr?, note? })
export const adminProcessWithdrawal = async (req, res) => {
  const id = Number(req.params.id);
  const action = String(req.body?.action || '').toLowerCase();
  const utr = req.body?.utr != null ? String(req.body.utr).trim() : null;
  const note = req.body?.note != null ? String(req.body.note).trim() : null;

  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid withdrawal id.' });
  }
  if (!WITHDRAWAL_STATUSES.includes(action) || action === 'pending') {
    return res.status(400).json({ success: false, message: 'Invalid action. Use paid or rejected.' });
  }

  const args = { p_id: id, p_admin_id: String(req.user.id), p_action: action };
  if (utr != null) args.p_utr = utr;
  if (note != null) args.p_note = note;

  const rpcRes = await supabase.rpc('admin_process_withdrawal', args);
  const result = unwrapRpc(rpcRes);
  if (!result.ok) {
    return res.status(400).json({ success: false, message: result.message });
  }
  const message =
    result.data?.message || (action === 'paid' ? 'Withdrawal marked paid.' : 'Withdrawal rejected.');
  return res.json({ success: true, message, data: result.data?.data || null });
};

// GET /api/admin/delivery-cash
export const adminListCash = async (req, res) => {
  const { data: partners, error } = await supabase
    .from('users')
    .select('id,name,phone')
    .in('role', DELIVERY_ROLES);
  if (error) {
    return res.status(400).json({ success: false, message: error.message });
  }

  const rows = [];
  for (const partner of partners || []) {
    const rpcRes = await supabase.rpc('get_delivery_wallet', {
      p_partner_id: String(partner.id),
    });
    const wallet = unwrapRpc(rpcRes);
    if (!wallet.ok) continue;
    const w = normalizeWallet(wallet.data);
    rows.push({
      partner_id: partner.id,
      partner_name: partner.name || null,
      partner_phone: partner.phone || null,
      wallet: { ...w },
    });
  }
  // cod_pending > 0 wale upar, baaki wallet proper sorted.
  rows.sort((a, b) => {
    const pendDiff = b.wallet.cod_pending - a.wallet.cod_pending;
    return pendDiff !== 0 ? pendDiff : b.wallet.cod_collected - a.wallet.cod_collected;
  });
  return res.json({ success: true, data: rows });
};

// POST /api/admin/delivery-cash/deposit  (body: { partner_id, amount, note? })
export const adminRecordDeposit = async (req, res) => {
  const partner_id = String(req.body?.partner_id || '');
  const amount = Number(req.body?.amount);
  const note = req.body?.note != null ? String(req.body.note).trim() : null;

  if (!partner_id) {
    return res.status(400).json({ success: false, message: 'Partner is required.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid amount.' });
  }

  const args = { p_partner_id: partner_id, p_amount: amount, p_admin_id: String(req.user.id) };
  if (note != null) args.p_note = note;

  const rpcRes = await supabase.rpc('admin_record_cash_deposit', args);
  const result = unwrapRpc(rpcRes);
  if (!result.ok) {
    return res.status(400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: 'Cash deposit recorded.', id: result.data?.id ?? null });
};
