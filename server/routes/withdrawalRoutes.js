import express from 'express';
import {
  getWallet,
  saveUpi,
  requestWithdrawal,
  adminListWithdrawals,
  adminProcessWithdrawal,
  adminListCash,
  adminRecordDeposit,
} from '../controllers/withdrawalController.js';
import { protect } from '../middleware/authMiddleware.js';
import { adminLooseLimiter, generalLimiter } from '../middleware/rateLimit.js';
import { supabase } from '../config/supabase.js';

const DELIVERY_ROLES = ['delivery_partner', 'delivery'];

// Role guard — `protect` ke baad chalta hai (req.user.id mila hota hai).
// Role users table se check karte hain (supabase user ke liye req.user me role
// nahi aata). Authorized nahi to 403, user nahi mila to 401.
const requireRole = (...allowedRoles) => async (req, res, next) => {
  const uid = String(req.user?.id || '');
  if (!uid) return res.status(401).json({ success: false, message: 'Not authorized' });
  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('role')
      .eq('id', uid)
      .maybeSingle();
    if (error || !user) {
      return res.status(401).json({ success: false, message: 'Not authorized' });
    }
    const role = String(user.role || '').toLowerCase();
    if (!allowedRoles.includes(role)) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
  } catch {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
  next();
};

// ---- Partner routes (delivery role only) ---
// Mounted at /api/delivery → GET /api/delivery/wallet etc.
const deliveryRouter = express.Router();
deliveryRouter.get('/wallet', protect, requireRole(...DELIVERY_ROLES), generalLimiter, getWallet);
deliveryRouter.put('/payout-upi', protect, requireRole(...DELIVERY_ROLES), generalLimiter, saveUpi);
deliveryRouter.post('/withdraw', protect, requireRole(...DELIVERY_ROLES), generalLimiter, requestWithdrawal);

// ---- Admin routes (admin role only) ---
// Mounted at /api/admin → GET /api/admin/withdrawals etc.
const adminRouter = express.Router();
adminRouter.get('/withdrawals', protect, requireRole('admin'), adminLooseLimiter, adminListWithdrawals);
adminRouter.post('/withdrawals/:id/process', protect, requireRole('admin'), adminLooseLimiter, adminProcessWithdrawal);
adminRouter.get('/delivery-cash', protect, requireRole('admin'), adminLooseLimiter, adminListCash);
adminRouter.post('/delivery-cash/deposit', protect, requireRole('admin'), adminLooseLimiter, adminRecordDeposit);

export default deliveryRouter;
export { adminRouter };
