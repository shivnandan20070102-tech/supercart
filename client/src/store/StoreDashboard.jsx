import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  ImagePlus,
  IndianRupee,
  LogOut,
  Mail,
  MapPin,
  Minus,
  Package,
  PackageCheck,
  ScanBarcode,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Store,
  Trash2,
  Truck,
  User,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../config/supabase';
import { markOrderPackedApi, fetchDeliveryPartnersApi } from '../services/api';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import BarcodeField from '../components/BarcodeField';
import { barcodesMatch } from '../utils/barcodeVerify';
import ComplaintForm from '../components/ComplaintForm';
import { buildProductPayload, canManageProduct } from './storeProductAccess';
import { playOrderSound, preloadOrderSound, unlockOrderAudio } from '../utils/orderSound';
import InactivityGuard from '../components/InactivityGuard';
import { fetchCategories } from '../services/categories';

// PACK-FIRST: jo bhi order aaye, kisi bhi store se — pehle To-Pack me aayega,
// pack hoke hi aage badhega. Status key normalize (space/hyphen -> underscore,
// lowercase) taaki 'Out for Delivery' / 'out-for-delivery' / 'out_for_delivery'
// sab ek jaise match hon aur koi order tab se chhoote nahi.
const normalizeStatusKey = (s) =>
  String(s || 'placed').trim().toLowerCase().replace(/[\s-]+/g, '_');
// Store queue (unpacked) — ye sab To-Pack me dikhenge, delivery ke liye NOT ready.
const NEED_PACK_STATUSES = new Set([
  'placed',
  'pending',
  'pending_assignment',
  'processing',
  'confirmed',
  'created',
]);
const CLOSED_STATUSES = new Set(['delivered', 'cancelled', 'failed', 'completed']);
const PACKED_STATUSES = new Set(['packed', 'assigned', 'accepted', 'picked_up', 'out_for_delivery', 'shipped']);

const statusLower = (s) => normalizeStatusKey(s);

const prettifyStatus = (status) =>
  String(status || 'Placed').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const isPackable = (order) => {
  // SIRF store-queue (placed/pending_assignment) pack ho sakta hai.
  // packed/assigned/accepted/... par button mat dikhao — warna assigned order
  // wapas 'packed' regress ho jayega (delivery state bigad jayegi).
  const s = statusLower(order.status);
  return NEED_PACK_STATUSES.has(s);
};

const formatDateTime = (value) => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return String(value);
  }
};

const formatAddress = (addr) => {
  if (!addr || typeof addr !== 'object') return 'Address not available';
  const parts = [
    addr.houseNo ? `${addr.houseNo}` : '',
    addr.address || addr.formattedAddress || addr.label || '',
    addr.landmark ? `Near ${addr.landmark}` : '',
    addr.area,
    addr.city,
    addr.pincode || addr.postalCode,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : 'Address not available';
};

const normalizeItems = (order) => {
  const raw = order.order_items || order.orderItems || order.items || [];
  if (!Array.isArray(raw)) return [];
  return raw.map((it) => ({
    name: it.name || 'Item',
    quantity: Number(it.quantity ?? it.qty ?? 1) || 1,
    price: Number(it.price ?? 0) || 0,
    unit: it.unit || '',
    // Product image: order item me stored URL prefer karo (Cart checkout par
    // image + productId save hota hai). Na ho to productId se products table
    // se resolve hota hai (productImageById map, neeche).
    image: it.image || it.imageUrl || it.img || '',
    productId: it.productId ?? it.product_id ?? it.id ?? null,
  }));
};

// Haversine distance (km) — rider-to-store display ke liye (client copy)
const haversineKm = (lat1, lon1, lat2, lon2) => {
  const nums = [lat1, lon1, lat2, lon2].map(Number);
  if (nums.some((v) => !Number.isFinite(v))) return null;
  const R = 6371;
  const dLat = ((nums[2] - nums[0]) * Math.PI) / 180;
  const dLon = ((nums[3] - nums[1]) * Math.PI) / 180;
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos((nums[0] * Math.PI) / 180) * Math.cos((nums[2] * Math.PI) / 180) * s2 * s2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const numOrNull = (v) => {
  if (typeof v === 'number' && !Number.isNaN(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
  }
  return null;
};

// ---- Products stock helpers (canonical: stock_quantity / is_in_stock /
// low_stock_threshold; purane stock/in_stock fallback — sync trigger mirror) ----
const stockQtyOf = (p) => {
  const n = Number(p?.stock_quantity ?? p?.stock);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
};
const stockThresholdOf = (p) => {
  const t = Number(p?.low_stock_threshold);
  return Number.isFinite(t) && t >= 0 ? Math.floor(t) : 5;
};
// 'out' (0) | 'low' (threshold se kam, par 0 nahi) | 'ok'
const stockStateOf = (p) => {
  const q = stockQtyOf(p);
  if (q <= 0) return 'out';
  if (q <= stockThresholdOf(p)) return 'low';
  return 'ok';
};

const statusBadgeCls = (status) => {
  const s = statusLower(status);
  if (NEED_PACK_STATUSES.has(s)) return 'bg-amber-400 text-slate-950';
  if (s === 'packed') return 'bg-sky-400 text-slate-950';
  if (['assigned', 'accepted', 'out_for_delivery', 'shipped'].includes(s)) return 'bg-violet-400 text-slate-950';
  if (s === 'delivered') return 'bg-emerald-500 text-slate-950';
  if (CLOSED_STATUSES.has(s)) return 'bg-slate-600 text-slate-200';
  return 'bg-slate-600 text-slate-200';
};

// ---- Summary strip helpers (Aaj ke orders — local date key) ----
const dayKey = (iso) => {
  try {
    return new Date(iso).toLocaleDateString('en-CA');
  } catch {
    return '';
  }
};
const todayKey = () => new Date().toLocaleDateString('en-CA');

// ---- Store timing helpers (Admin-set Opening/Closing Time) ----
// Supabase TIME "HH:MM:SS" ya "HH:MM" dono chalenge. NULL/'' = timing set nahi.
const parseTimeToMinutes = (t) => {
  if (t == null || t === '') return null;
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
};

// nowMinutes: 0..1439 (local device time). Overnight range (22:00-06:00) supported.
const isStoreOpenAt = (opening, closing, nowMinutes) => {
  const open = parseTimeToMinutes(opening);
  const close = parseTimeToMinutes(closing);
  if (open == null || close == null) return null; // timing set nahi
  if (open === close) return true; // 24 ghante khula
  if (open < close) return nowMinutes >= open && nowMinutes < close;
  return nowMinutes >= open || nowMinutes < close; // raat-bhar
};

// "09:00:00" -> "09:00" display ke liye
const formatTimeShort = (t) => {
  if (t == null || t === '') return '';
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(t);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
};

const StoreDashboard = () => {
  const navigate = useNavigate();
  const [manager, setManager] = useState(null);
  const [stores, setStores] = useState([]);
  const [orders, setOrders] = useState([]);
  const [customersById, setCustomersById] = useState(new Map());
  const [partnersById, setPartnersById] = useState(new Map());
  const [productImageById, setProductImageById] = useState(new Map());
  const [productBarcodeById, setProductBarcodeById] = useState(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [tab, setTab] = useState('new'); // new | packed | all | products | support
  const [packingId, setPackingId] = useState(null);
  const [verifiedItemsByOrder, setVerifiedItemsByOrder] = useState({});
  const [scannerTarget, setScannerTarget] = useState(null);
  const [scanError, setScanError] = useState('');
  const [showProfile, setShowProfile] = useState(false);
  // Products section: apne store(s) ke products + per-row stock editing state.
  const [storeProducts, setStoreProducts] = useState([]);
  const [updatingStockId, setUpdatingStockId] = useState(null);
  const [stockDrafts, setStockDrafts] = useState({}); // productId -> typed input string
  // Product FULL CONTROL (Add/Edit/Delete) — sirf apne store ke products.
  const emptyManagedProduct = { name: '', category: '', unit: '', price: '', original_price: '', description: '', image: '', barcode_number: '', stock_quantity: 50, low_stock_threshold: 5, store_id: '' };
  const [categories, setCategories] = useState([]);
  const [productModal, setProductModal] = useState(null); // null | { mode: 'add' } | { mode: 'edit', product }
  const [productForm, setProductForm] = useState(emptyManagedProduct);
  const [productImageFile, setProductImageFile] = useState(null);
  const [productImagePreview, setProductImagePreview] = useState('');
  const [savingProduct, setSavingProduct] = useState(false);
  const [deletingProductId, setDeletingProductId] = useState(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const toastTimerRef = useRef(null);
  const [openTogglingId, setOpenTogglingId] = useState(null); // store.id while toggling
  const [confirmOpenStore, setConfirmOpenStore] = useState(null); // store row awaiting confirm

  const storeIds = useMemo(() => stores.map((s) => s.id), [stores]);

  const showToast = useCallback((message) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 4500);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);

  // Sirf manager ke linked stores ke orders + customer/partner naam lao.
  const loadOrders = useCallback(async (ids) => {
    if (!ids || ids.length === 0) {
      setOrders([]);
      return;
    }
    const { data, error: ordersError } = await supabase
      .from('orders')
      .select('*')
      .in('store_id', ids)
      .order('created_at', { ascending: false })
      .limit(100);
    if (ordersError) throw ordersError;

    const merged = new Map();
    for (const o of data || []) {
      if (o && o.id != null) merged.set(o.id, o);
    }
    const rows = [...merged.values()].sort(
      (a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0),
    ).slice(0, 100);
    const userIds = [...new Set(rows.map((o) => o.user_id).filter(Boolean))];
    const partnerIds = [...new Set(rows.map((o) => o.delivery_boy_id).filter(Boolean).map(String))];
    const allIds = [...new Set([...userIds, ...partnerIds])];
    if (allIds.length > 0) {
      // Partner distance display ke liye live location bhi lao (columns na
      // bane hon to query fail hogi — tab bina location ke retry karo).
      let users = null;
      try {
        const res = await supabase.from('users').select('id,name,phone,current_lat,current_lng').in('id', allIds);
        if (res.error) throw res.error;
        users = res.data;
      } catch {
        const res = await supabase.from('users').select('id,name,phone').in('id', allIds);
        users = res.data;
      }
      const custMap = new Map();
      const partMap = new Map();
      for (const u of users || []) {
        if (userIds.includes(u.id)) custMap.set(u.id, u);
        if (partnerIds.includes(String(u.id))) partMap.set(String(u.id), u);
      }
      // Partner name users table me nahi mile to delivery_profiles se bharo,
      // taaki store panel me random-id na dikhe (sahi naam dikhe).
      if (partnerIds.length > 0) {
        const profRes = await supabase.from('delivery_profiles').select('user_id,name').in('user_id', partnerIds);
        for (const p of profRes.data || []) {
          if (!partMap.get(String(p.user_id))?.name && p.name) {
            partMap.set(String(p.user_id), { ...(partMap.get(String(p.user_id)) || {}), name: p.name });
          }
        }
      }
      // RLS ke karan store manager users/delivery_profiles direct read nahi kar
      // sakta — backend (SERVICE_ROLE) se partner id+name+phone lao aur jo
      // abhi bhi missing hain unhe fill karo (random-id fix).
      if (partnerIds.length > 0) {
        try {
          const partners = await fetchDeliveryPartnersApi();
          for (const p of partners || []) {
            const pid = String(p?.user_id);
            if (partnerIds.includes(pid)) {
              const cur = partMap.get(pid) || {};
              partMap.set(pid, {
                ...cur,
                name: cur.name || p?.name || '',
                phone: cur.phone || p?.phone || '',
              });
            }
          }
        } catch (e) {
          console.warn('[StoreDashboard] partner fetch failed:', e?.message);
        }
      }
      setCustomersById(custMap);
      setPartnersById(partMap);
    }
    // Item images: jin order items me image URL nahi hai, unke productId se
    // products table se actual image resolve karo (placeholder nahi).
    try {
      const missingIds = new Set();
      for (const o of rows) {
        for (const it of normalizeItems(o)) {
          if (it.productId != null && String(it.productId).trim() !== '' && !Number.isNaN(Number(it.productId))) {
            missingIds.add(Number(it.productId));
          }
        }
      }
      if (missingIds.size > 0) {
        let productResult = await supabase.from('products').select('id,image,barcode_number').in('id', [...missingIds]);
        if (productResult.error && /barcode_number|column|schema cache/i.test(productResult.error.message || '')) {
          productResult = await supabase.from('products').select('id,image').in('id', [...missingIds]);
        }
        if (productResult.error) throw productResult.error;
        const prods = productResult.data;
        const imgMap = new Map();
        const barcodeMap = new Map();
        for (const p of prods || []) {
          if (p?.image) imgMap.set(Number(p.id), p.image);
          if (p?.barcode_number) barcodeMap.set(Number(p.id), String(p.barcode_number).trim());
        }
        setProductImageById(imgMap);
        setProductBarcodeById(barcodeMap);
      } else {
        setProductImageById(new Map());
        setProductBarcodeById(new Map());
      }
    } catch {
      /* image resolve fail ho to existing fallback UI rahega */
    }
    setOrders(rows);
  }, []);

  // Sirf apne store(s) ke products — global/orphan rows kabhi load nahi karo.
  // Naye columns na bane hon (migration pending) to purane stock par fallback.
  const loadProducts = useCallback(async (ids) => {
    const list = (ids || []).map((v) => Number(v)).filter((n) => !Number.isNaN(n));
    try {
      setCategories(await fetchCategories());
    } catch (error) {
      setError(`Categories: ${error.message}`);
    }
    if (list.length === 0) {
      setStoreProducts([]);
      return;
    }
    let rows = null;
    try {
      const res = await supabase
        .from('products')
        .select('id,name,category,image,barcode_number,unit,stock_quantity,low_stock_threshold,is_in_stock,store_id')
        .in('store_id', list)
        .order('name', { ascending: true });
      if (res.error) throw res.error;
      rows = res.data;
    } catch (e) {
      if (!/stock_quantity|barcode_number|column|schema cache/i.test(e?.message || '')) throw e;
      const res = await supabase
        .from('products')
        .select('id,name,category,image,unit,stock,in_stock,store_id')
        .in('store_id', list)
        .order('name', { ascending: true });
      if (res.error) throw res.error;
      rows = res.data;
    }
    setStoreProducts(
      (rows || []).filter((p) => list.includes(Number(p.store_id))),
    );
  }, []);

  // Init: role check -> store_staff link -> stores -> orders
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      try {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
          navigate('/store/login', { replace: true });
          return;
        }
        // My Profile ke liye naam + email (+phone) bhi lao. Purani users table
        // me email column na ho to auth email fallback rahega.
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
        if (mounted) {
          setManager({
            id: user.id,
            name: profile?.name || 'Store Manager',
            email: profile?.email || user.email || '',
            phone: profile?.phone || '',
          });
        }

        const { data: links, error: linkError } = await supabase
          .from('store_staff')
          .select('store_id')
          .eq('user_id', user.id);
        if (linkError) throw new Error('store_staff table not found. Run server/supabase_multi_store.sql in Supabase.');
        const ids = [...new Set((links || []).map((r) => Number(r.store_id)).filter((n) => !Number.isNaN(n)))];
        if (ids.length === 0) {
          if (mounted) {
            setError('You are not linked to any store. Ask the admin to assign a store (store_staff table).');
            setLoading(false);
          }
          return;
        }

        const { data: storeRows } = await supabase.from('stores').select('*').in('id', ids);
        if (mounted) setStores(storeRows || ids.map((id) => ({ id })));

        await loadOrders(ids);
        await loadProducts(ids);
        if (mounted) setLoading(false);
      } catch (e) {
        if (mounted) {
          setError(e.message || 'Could not load orders.');
          setLoading(false);
        }
      }
    };
    init();
    return () => {
      mounted = false;
    };
  }, [loadOrders, loadProducts, navigate]);

  // Order sound: file pehle se preload + pehle click par autoplay unlock.
  // Bina iske Chrome pehla sound "NotAllowedError" se block kar deta hai
  // aur popup silent khulta hai.
  useEffect(() => {
    preloadOrderSound();
    window.addEventListener('pointerdown', unlockOrderAudio, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockOrderAudio);
    };
  }, []);

  // Store timing banner ke liye clock — har 30 sec me re-check taaki
  // Opening/Closing Time cross hote hi banner apne-aap update ho jaye.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Realtime: sirf apne linked store(s) ka naya/updated order turant list me.
  useEffect(() => {
    if (storeIds.length === 0) return undefined;
    const filter = storeIds.length === 1 ? `store_id=eq.${storeIds[0]}` : `store_id=in.(${storeIds.join(',')})`;
    const channel = supabase
      .channel(`store-orders-${storeIds.join('-')}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter }, async (payload) => {
        if (payload.eventType === 'INSERT') {
          // Popup/toast ke SAATH sound — ye line missing thi, isliye
          // popup dikhta tha par awaz nahi bajti thi.
          playOrderSound();
          showToast(`New order received! #${payload.new?.id}`);
        }
        try {
          await loadOrders(storeIds);
        } catch (e) {
          setError(e.message || 'Refresh failed.');
        }
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [storeIds, loadOrders, showToast]);

  // Realtime: products table me koi bhi change (order se stock ghata, admin
  // ya is panel se update hua) turant list me — alag polling nahi chahiye.
  useEffect(() => {
    if (storeIds.length === 0) return undefined;
    const channel = supabase
      .channel(`store-products-${storeIds.join('-')}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, async () => {
        try {
          await loadProducts(storeIds);
        } catch {
          /* agla refresh/retry sambhal lega */
        }
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [storeIds, loadProducts]);

  // Realtime: stores table par is_open / admin_force_closed badla (owner ke
  // apne toggle se ya Admin ke force-close se) to turant UI me reflect karo —
  // bina refresh ke. Unmount par unsubscribe.
  useEffect(() => {
    if (storeIds.length === 0) return undefined;
    const channel = supabase
      .channel(`store-open-${storeIds.join('-')}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stores' }, (payload) => {
        const changed = payload.new;
        if (!changed || !storeIds.includes(Number(changed.id))) return;
        setStores((prev) => prev.map((s) => (Number(s.id) === Number(changed.id) ? { ...s, ...changed } : s)));
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [storeIds]);

  // Owner ka Online/Offline toggle handler — sirf RPC se (direct stores UPDATE
  // RLS se blocked hai). Error aaye to ASLI code/message lal banner me.
  const toggleStoreOpen = async (store, open) => {
    if (openTogglingId) return;
    if (store?.admin_force_closed) {
      setError('Admin ne aapka store band kiya hai — aap ise khol nahi sakte.');
      return;
    }
    setOpenTogglingId(store.id);
    setError('');
    try {
      const { error: rpcError } = await supabase.rpc('set_my_store_open', {
        p_store_id: store.id,
        p_open: open,
      });
      if (rpcError) throw rpcError;
      // Optimistic update + confirm popup close.
      setStores((prev) => prev.map((s) => (Number(s.id) === Number(store.id) ? { ...s, is_open: open } : s)));
      setConfirmOpenStore(null);
      showToast(open ? 'Store ab ONLINE hai 🟢' : 'Store ab OFFLINE hai 🔴');
    } catch (e) {
      setError(`${e?.message || 'Could not update store status'} (code: ${e?.code || 'unknown'})`);
    } finally {
      setOpenTogglingId(null);
    }
  };

  // Pending/preparing orders ki ginti (confirm popup ke liye).
  const pendingCountFor = (storeId) =>
    orders.filter((o) => {
      const s = statusLower(o.status);
      return Number(o.store_id) === Number(storeId) && NEED_PACK_STATUSES.has(s);
    }).length;

  // Effective open status (store_is_open logic ka client mirror).
  const isStoreEffectivelyOpen = (store) =>
    store?.is_open !== false &&
    store?.admin_force_closed !== true &&
    store?.all_stores_closed !== true;

  const handlePack = async (order) => {
    if (packingId) return;
    const items = normalizeItems(order);
    const verifiedItems = (verifiedItemsByOrder[order.id] || []).filter(Boolean);
    if (items.length === 0 || !items.every((_, index) => verifiedItems.some((entry) => entry.index === index))) {
      setError('Pack karne se pehle har product ka barcode verify karo.');
      return;
    }
    setPackingId(order.id);
    setError('');
    try {
      const res = await markOrderPackedApi(order.id, verifiedItems);
      if (!res.success) throw new Error(res.message || 'Could not mark as packed.');
      showToast(res.assigned ? `Order #${order.id} packed ✅ — partner assigned 🎉` : `Order #${order.id} packed ✅ — partner pending`);
      await loadOrders(storeIds);
    } catch (e) {
      const raw = e.message || '';
      // Network tab + Console me EXACT error log karo taaki debug me
      // "Failed to fetch" ke peeche ki wajah (server down? galat URL?
      // offline? RLS?) turant pata chale. UI me user-friendly text rahega.
      console.error(`[StorePanel] Mark as Packed fail (order #${order.id}):`, e);
      // Dono paths fail (backend down + direct save fail, e.g. device offline):
      // raw TypeError ke bajaye samajh-aane wala message dikhao.
      const friendly = /failed to fetch|networkerror|load failed/i.test(raw)
        ? 'Could not connect to the backend server and direct save also failed. Check your internet/server and try again. (Tip: make sure `npm run dev` is running in server/; check VITE_API_BASE_URL in client/.env. The exact error is logged in the Console/Network tab.)'
        : raw || 'Could not mark as packed. Check that the backend server is running.';
      setError(friendly);
    } finally {
      setPackingId(null);
    }
  };

  // Stock turant Supabase me save karo (sync trigger purane columns mirror
  // karta hai). +/- 1 karta hai, Update exact typed quantity likhta hai.
  const saveStock = async (product, nextQty) => {
    const qty = Math.floor(Number(nextQty));
    if (!product || !Number.isFinite(qty) || qty < 0) {
      setError('Enter a valid quantity (0 or more).');
      return;
    }
    if (!canManageProduct(product, storeIds)) {
      setError('You can only update stock of your own store products.');
      return;
    }
    if (updatingStockId) return;
    setUpdatingStockId(product.id);
    setError('');
    try {
      let updError = null;
      try {
        const res = await supabase.from('products').update({ stock_quantity: qty }).eq('id', product.id);
        updError = res.error;
        // Naye columns abhi bane na hon to purane `stock` par likho.
        if (updError && /stock_quantity|column|schema cache/i.test(updError.message || '')) {
          const retry = await supabase.from('products').update({ stock: qty }).eq('id', product.id);
          updError = retry.error;
        }
      } catch (e) {
        updError = e;
      }
      if (updError) throw updError;
      setStockDrafts((prev) => {
        const next = { ...prev };
        delete next[product.id];
        return next;
      });
      await loadProducts(storeIds);
      showToast(`${product.name}: stock updated to ${qty}`);
    } catch (e) {
      setError(e.message || 'Could not update stock. Please try again.');
    } finally {
      setUpdatingStockId(null);
    }
  };

  const bumpStock = (product, delta) => saveStock(product, stockQtyOf(product) + delta);

  const saveDraftStock = (product) => {
    const raw = stockDrafts[product.id];
    saveStock(product, raw !== undefined ? raw : stockQtyOf(product));
  };

  // ---- Product FULL CONTROL (Add/Edit/Delete — sirf APNE store ke) ----
  // Har handler pehle canManageProduct guard lagata hai (UI-level). Asli
  // enforcement DB RLS karta hai (supabase_store_product_policy.sql) — koi
  // doosre store ka id guess karke bhi write nahi kar sakta.
  const openAddProduct = () => {
    if (storeIds.length === 0) {
      setError('You are not linked to any store.');
      return;
    }
    setProductForm({ ...emptyManagedProduct, store_id: storeIds.length === 1 ? String(storeIds[0]) : '' });
    setProductImageFile(null);
    setProductImagePreview('');
    setProductModal({ mode: 'add' });
  };

  const openEditProduct = (product) => {
    if (!canManageProduct(product, storeIds)) {
      setError('You can only edit products of your own store.');
      return;
    }
    setProductForm({
      ...emptyManagedProduct,
      name: product.name || '',
      category: product.category || '',
      unit: product.unit || '',
      price: product.price ?? '',
      original_price: product.original_price ?? product.originalPrice ?? '',
      description: product.description || '',
      image: product.image || '',
      stock_quantity: product.stock_quantity ?? product.stock ?? 0,
      low_stock_threshold: product.low_stock_threshold ?? 5,
      barcode_number: product.barcode_number || '',
      store_id: String(product.store_id ?? ''),
    });
    setProductImageFile(null);
    setProductImagePreview(product.image || '');
    setProductModal({ mode: 'edit', product });
  };

  const saveManagedProduct = async (event) => {
    event.preventDefault();
    if (savingProduct) return;
    // Edit me product apne store ka hi hona chahiye (guard).
    if (productModal?.mode === 'edit' && !canManageProduct(productModal.product, storeIds)) {
      setError('You can only edit products of your own store.');
      return;
    }
    // Naya product hamesha APNE store se link hoga (global nahi ban sakta).
    const targetStoreId = productModal?.mode === 'edit'
      ? productModal.product.store_id
      : productForm.store_id;
    if (!canManageProduct({ store_id: targetStoreId }, storeIds)) {
      setError('Product must be linked to your own store.');
      return;
    }
    setSavingProduct(true);
    setError('');
    try {
      let image = String(productForm.image || '').trim();
      if (productImageFile) {
        const path = `products/${crypto.randomUUID()}-${productImageFile.name}`;
        const upload = await supabase.storage.from('product-images').upload(path, productImageFile, { contentType: productImageFile.type });
        if (upload.error) throw upload.error;
        image = supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl;
      }
      const { payload, error: validationError } = buildProductPayload({ ...productForm, image }, targetStoreId);
      if (validationError) throw new Error(validationError);
      const result = productModal?.mode === 'edit'
        ? await supabase.from('products').update(payload).eq('id', productModal.product.id)
        : await supabase.from('products').insert(payload);
      if (result.error) {
        console.error('[StorePanel] Product save failed:', {
          operation: productModal?.mode === 'edit' ? 'update' : 'insert',
          payload,
          error: result.error,
        });
        throw result.error;
      }
      setProductModal(null);
      setProductForm(emptyManagedProduct);
      setProductImageFile(null);
      setProductImagePreview('');
      await loadProducts(storeIds);
      showToast(productModal?.mode === 'edit' ? 'Product updated.' : 'Product added to your store.');
    } catch (e) {
      const raw = e.message || '';
      setError(/row-level security|violates/i.test(raw)
        ? 'Not allowed — you can only manage products of your own store.'
        : raw || 'Could not save product. Please try again.');
    } finally {
      setSavingProduct(false);
    }
  };

  const deleteManagedProduct = async (product) => {
    if (!canManageProduct(product, storeIds)) {
      setError('You can only delete products of your own store.');
      return;
    }
    if (!window.confirm(`Delete "${product.name}" from your store?`)) return;
    if (deletingProductId) return;
    setDeletingProductId(product.id);
    setError('');
    try {
      const { error } = await supabase.from('products').delete().eq('id', product.id);
      if (error) throw error;
      await loadProducts(storeIds);
      showToast(`"${product.name}" deleted.`);
    } catch (e) {
      const raw = e.message || '';
      setError(/row-level security|violates/i.test(raw)
        ? 'Not allowed — you can only delete products of your own store.'
        : raw || 'Could not delete product. Please try again.');
    } finally {
      setDeletingProductId(null);
    }
  };

  const handleLogout = async () => {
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

  const visibleOrders = useMemo(() => {
    if (tab === 'products' || tab === 'support') return [];
    if (tab === 'new') return orders.filter((o) => NEED_PACK_STATUSES.has(statusLower(o.status)));
    if (tab === 'packed') return orders.filter((o) => PACKED_STATUSES.has(statusLower(o.status)));
    return orders;
  }, [orders, tab]);

  // Products: Out of Stock sabse upar, phir Low Stock, phir baaki (naam se).
  const sortedProducts = useMemo(() => {
    const rank = (p) => {
      const s = stockStateOf(p);
      return s === 'out' ? 0 : s === 'low' ? 1 : 2;
    };
    return [...storeProducts].sort(
      (a, b) => rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || '')),
    );
  }, [storeProducts]);

  const newCount = orders.filter((o) => NEED_PACK_STATUSES.has(statusLower(o.status))).length;

  // ---- 1. Summary strip: Supabase realtime orders se live counts ----
  // orders state realtime subscription (INSERT/UPDATE) par refresh hota hai,
  // isliye ye counts bhi real-time hain — alag polling ki zaroorat nahi.
  const summary = useMemo(() => {
    const tk = todayKey();
    let today = 0;
    let pending = 0;
    let packed = 0;
    for (const o of orders) {
      if (dayKey(o?.created_at) === tk) today += 1;
      const s = statusLower(o?.status);
      if (NEED_PACK_STATUSES.has(s)) pending += 1;
      if (s === 'packed') packed += 1;
    }
    return { today, pending, packed };
  }, [orders]);

  // ---- 3. Store timing banner: Opening/Closing Time (Admin-set) ----
  // Sirf informational — orders phir bhi dikhte rahenge, koi blocking nahi.
  // nowTick har 30 sec update hota hai taaki banner time cross par refresh ho.
  const timingInfo = useMemo(() => {
    void nowTick;
    const d = new Date();
    const nowMinutes = d.getHours() * 60 + d.getMinutes();
    const timed = (stores || [])
      .map((s) => {
        const hasTiming = parseTimeToMinutes(s?.opening_time) != null && parseTimeToMinutes(s?.closing_time) != null;
        if (!hasTiming) return null;
        return {
          id: s.id,
          name: s.store_name || `Store #${s.id}`,
          opening: s.opening_time,
          closing: s.closing_time,
          open: isStoreOpenAt(s.opening_time, s.closing_time, nowMinutes),
        };
      })
      .filter(Boolean);
    const closed = timed.filter((t) => t.open === false);
    return { timed, closed };
  }, [stores, nowTick]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-emerald-300">
        <div className="text-sm font-semibold tracking-[0.2em] uppercase">Loading store orders...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 pb-24 text-white">
      <InactivityGuard loginPath="/store/login" />
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-slate-800 bg-slate-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-500 text-slate-950">
              <Store className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h1
                className="truncate text-base font-black leading-tight"
                title={stores.length > 0 ? stores.map((s) => s.store_name || `Store #${s.id}`).join(' • ') : 'Store Panel'}
              >
                {stores.length > 0 ? stores.map((s) => s.store_name || `Store #${s.id}`).join(' • ') : 'Store Panel'}
              </h1>
              {/* Store ka exact location/address — sirf dekhne ke liye (read-only).
                  Store Manager yahan se address change NAHI kar sakta — location
                  sirf ADMIN panel se set/edit hoti hai. */}
              {stores.length > 0 && (
                <p
                  className="mt-0.5 flex items-start gap-1 text-[11px] leading-snug text-slate-300"
                  title={
                    stores
                      .map((s) => `${s.store_name || `Store #${s.id}`}: ${s.address || 'Address not available'}${s.latitude != null && s.longitude != null ? ` (${s.latitude}, ${s.longitude})` : ''}`)
                      .join(' | ')
                  }
                >
                  <MapPin className="mt-[1px] h-3 w-3 shrink-0 text-emerald-400" />
                  <span className="line-clamp-2">
                    {stores.length === 1
                      ? stores[0].address || 'Address not available'
                      : stores.map((s) => `${s.store_name || `#${s.id}`}: ${s.address || 'Address not available'}`).join(' • ')}
                  </span>
                </p>
              )}
              <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-slate-400">
                <User className="h-3 w-3 shrink-0" />
                <span className="truncate">{manager?.name || 'Store Manager'}</span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* ---- Big Online/Offline toggle (owner) — 1 store hoga to sidha, multiple me per-store list ---- */}
            {stores.length > 0 && (
              <div className="flex flex-col items-end gap-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-black uppercase tracking-wide ${isStoreEffectivelyOpen(stores[0]) ? 'text-emerald-300' : 'text-rose-300'}`}
                  >
                    {isStoreEffectivelyOpen(stores[0]) ? 'Open' : 'Closed'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isStoreEffectivelyOpen(stores[0])}
                    aria-label={`${stores[0].store_name || 'Store'} Online/Offline toggle`}
                    disabled={Boolean(stores[0].admin_force_closed) || openTogglingId === stores[0].id}
                    title={
                      stores[0].admin_force_closed
                        ? `Admin ne band kiya hai${stores[0].closed_reason ? `: ${stores[0].closed_reason}` : ''}`
                        : isStoreEffectivelyOpen(stores[0])
                          ? 'Store band karne ke liye dabao'
                          : 'Store kholne ke liye dabao'
                    }
                    onClick={() => {
                      if (isStoreEffectivelyOpen(stores[0])) {
                        setConfirmOpenStore(stores[0]); // offline = confirm popup
                      } else {
                        toggleStoreOpen(stores[0], true);
                      }
                    }}
                    className={`relative h-7 w-12 shrink-0 rounded-full border transition disabled:opacity-50 ${isStoreEffectivelyOpen(stores[0]) ? 'border-emerald-400 bg-emerald-500' : 'border-rose-500 bg-rose-600'}`}
                  >
                    <span
                      className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${isStoreEffectivelyOpen(stores[0]) ? 'left-[26px]' : 'left-0.5'}`}
                    />
                  </button>
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${isStoreEffectivelyOpen(stores[0]) ? 'bg-emerald-400' : 'bg-rose-500'}`}
                  />
                </div>
                {Boolean(stores[0].admin_force_closed) && stores[0].closed_reason && (
                  <p className="max-w-[220px] text-right text-[10px] font-bold text-rose-300">
                    Closed by admin: {stores[0].closed_reason}
                  </p>
                )}
              </div>
            )}
            {/* My Profile toggle — naam/email/store read-only dekhne ke liye */}
            <button
              type="button"
              onClick={() => setShowProfile((v) => !v)}
              aria-label="My Profile"
              aria-expanded={showProfile}
              title="My Profile"
              className={`flex h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-black transition ${
                showProfile ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <User className="h-5 w-5" />
              <span className="hidden sm:inline">Profile</span>
              <ChevronDown className={`h-3.5 w-3.5 transition ${showProfile ? 'rotate-180' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => loadOrders(storeIds)}
              aria-label="Refresh orders"
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-800 text-slate-200 transition hover:bg-slate-700"
            >
              <RefreshCw className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Logout"
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-800 text-rose-300 transition hover:bg-slate-700"
            >
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </div>
        {/* Tabs */}
        <div className="mx-auto flex max-w-5xl gap-2 px-4 pb-3">
          {[
            { id: 'new', label: `To Pack (${newCount})` },
            { id: 'packed', label: 'Packed & Beyond' },
            { id: 'all', label: `All (${orders.length})` },
            { id: 'products', label: `Products (${storeProducts.length})` },
            { id: 'support', label: 'Support' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-pressed={tab === t.id}
              className={`min-h-[40px] flex-1 rounded-xl text-xs font-black transition ${
                tab === t.id ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4">
        {/* ---- 3. Store band banner (sirf informational — orders neeche phir bhi dikhenge) ---- */}
        {timingInfo.closed.length > 0 && (
          <div role="status" className="mb-3 rounded-2xl border border-amber-500/50 bg-amber-950 px-4 py-3 text-sm text-amber-200">
            <p className="flex items-center gap-2 font-black">
              <Clock className="h-4 w-4 shrink-0" />
              {timingInfo.closed.length === 1
                ? `Store is closed — ${timingInfo.closed[0].name}`
                : `${timingInfo.closed.length} stores are closed`}
            </p>
            <ul className="mt-1.5 space-y-0.5 text-xs font-semibold text-amber-200/90">
              {timingInfo.closed.map((t) => (
                <li key={t.id}>
                  {t.name}: {formatTimeShort(t.opening)} – {formatTimeShort(t.closing)} (currently closed)
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-[11px] text-amber-200/70">
              Orders will still appear below — this is only a timing notice. Timing is set by the admin.
            </p>
          </div>
        )}

        {/* ---- 1. Summary strip (Supabase realtime counts) ---- */}
        <section aria-label="Today's summary" className="mb-3 grid grid-cols-3 gap-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 px-2 py-3 text-center">
            <p className="text-xl font-black text-white">{summary.today}</p>
            <p className="mt-0.5 text-[10px] font-black uppercase tracking-wide text-slate-400">Today's Orders</p>
          </div>
          <div className="rounded-2xl border border-amber-500/30 bg-slate-900 px-2 py-3 text-center">
            <p className="text-xl font-black text-amber-300">{summary.pending}</p>
            <p className="mt-0.5 text-[10px] font-black uppercase tracking-wide text-slate-400">Pending</p>
          </div>
          <div className="rounded-2xl border border-sky-500/30 bg-slate-900 px-2 py-3 text-center">
            <p className="text-xl font-black text-sky-300">{summary.packed}</p>
            <p className="mt-0.5 text-[10px] font-black uppercase tracking-wide text-slate-400">Packed</p>
          </div>
        </section>

        {/* ---- 2. My Profile (read-only — edit sirf Admin karta hai) ---- */}
        {showProfile && (
          <section aria-label="My Profile" className="mb-3 overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
            <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
              <User className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-black">My Profile</h2>
              <span className="ml-auto rounded-full bg-slate-800 px-2.5 py-1 text-[10px] font-bold text-slate-400">
                View only — admin can edit
              </span>
            </div>
            <div className="space-y-3 px-4 py-4 text-sm">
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
              <div className="border-t border-slate-800 pt-3">
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                  My Store{stores.length > 1 ? 's' : ''} ({stores.length})
                </p>
                {stores.length === 0 ? (
                  <p className="mt-1 text-xs text-slate-400">No linked store.</p>
                ) : (
                  <ul className="mt-1.5 space-y-2">
                    {stores.map((s) => (
                      <li key={s.id} className="rounded-xl bg-slate-800/70 p-3">
                        <p className="font-black text-emerald-300">{s.store_name || `Store #${s.id}`}</p>
                        <p className="mt-0.5 flex items-start gap-1 text-xs leading-relaxed text-slate-300">
                          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          {s.address || 'Address not available'}
                        </p>
                        {(s.opening_time || s.closing_time) && parseTimeToMinutes(s.opening_time) != null && parseTimeToMinutes(s.closing_time) != null ? (
                          <p className="mt-1 flex items-center gap-1 text-[11px] font-bold text-slate-400">
                            <Clock className="h-3 w-3" />
                            Timing: {formatTimeShort(s.opening_time)} – {formatTimeShort(s.closing_time)}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-[11px] text-slate-500">
                  Contact the admin to change your name or store details.
                </p>
              </div>
            </div>
          </section>
        )}

        {toast && (
          <div role="status" className="mb-3 rounded-2xl border border-emerald-500/40 bg-emerald-950 px-4 py-3 text-sm font-bold text-emerald-300">
            {toast}
          </div>
        )}
        {error && (
          <div role="alert" className="mb-3 rounded-2xl border border-rose-500/40 bg-rose-950 px-4 py-3 text-sm font-bold text-rose-300">
            {error}
          </div>
        )}

        {tab === 'support' ? (
          <div className="space-y-3">
            <p className="text-xs font-bold text-slate-400">
              Support — issue batao (photo ke saath), Admin jald jawab dega.
            </p>
            <ComplaintForm dark complainantType="store_manager" userId={manager?.id} userName={manager?.name || manager?.email || ''} />
          </div>
        ) : tab === 'products' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-400">
                {sortedProducts.length} product{sortedProducts.length === 1 ? '' : 's'} · your store{storeIds.length > 1 ? 's' : ''}
              </p>
              {storeIds.length > 0 && (
                <button
                  type="button"
                  onClick={openAddProduct}
                  className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-black text-slate-950 transition hover:bg-emerald-400 active:scale-95"
                >
                  <Plus className="h-4 w-4" /> Add Product
                </button>
              )}
            </div>
          {sortedProducts.length === 0 ? (
            <div className="rounded-3xl border border-slate-800 bg-slate-900 p-12 text-center">
              <Package className="mx-auto h-12 w-12 text-slate-600" />
              <h2 className="mt-4 text-lg font-black">No products found</h2>
              <p className="mt-1 text-xs text-slate-400">Products for your store(s) will appear here.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {sortedProducts.map((p) => {
                const qty = stockQtyOf(p);
                const th = stockThresholdOf(p);
                const state = stockStateOf(p);
                const busy = updatingStockId === p.id;
                const draft = stockDrafts[p.id];
                const storeName = stores.find((s) => Number(s.id) === Number(p.store_id))?.store_name || `Store #${p.store_id}`;
                // FULL CONTROL sirf apne store ke products par. RLS bhi yehi enforce karta hai.
                const manageable = canManageProduct(p, storeIds);
                const stockManageable = manageable;
                return (
                  <li
                    key={p.id}
                    className={`overflow-hidden rounded-3xl border bg-slate-900 ${
                      state === 'out'
                        ? 'border-rose-500/60'
                        : state === 'low'
                          ? 'border-amber-400/50'
                          : 'border-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-3 px-4 py-3">
                      {p.image ? (
                        <img
                          src={p.image}
                          alt=""
                          loading="lazy"
                          className="h-12 w-12 shrink-0 rounded-xl bg-slate-800 object-contain"
                          onError={(e) => { try { e.currentTarget.style.display = 'none'; } catch { /* ignore */ } }}
                        />
                      ) : (
                        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-slate-800">
                          <Package className="h-5 w-5 text-slate-500" />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-black text-white">{p.name}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {p.unit || '—'} · {storeName}
                        </p>
                        <p className={`mt-1 text-xs font-black ${
                          state === 'out' ? 'text-rose-400' : state === 'low' ? 'text-amber-300' : 'text-emerald-300'
                        }`}>
                          {state === 'out'
                            ? 'Out of Stock — 0 available'
                            : state === 'low'
                              ? `Low Stock — only ${qty} left (alert at ${th})`
                              : `${qty} available`}
                        </p>
                      </div>
                      {state === 'out' ? (
                        <span className="shrink-0 rounded-full bg-rose-600 px-3 py-1 text-[10px] font-black uppercase tracking-wide text-white">
                          Out of Stock
                        </span>
                      ) : state === 'low' ? (
                        <span className="shrink-0 rounded-full bg-amber-400 px-3 py-1 text-[10px] font-black uppercase tracking-wide text-slate-950">
                          Low Stock
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[10px] font-black uppercase tracking-wide text-emerald-300">
                          In Stock
                        </span>
                      )}
                      {manageable && (
                        <span className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Edit ${p.name}`}
                            title={`Edit ${p.name}`}
                            onClick={() => openEditProduct(p)}
                            className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-800 text-sky-300 transition hover:bg-slate-700 active:scale-95"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${p.name}`}
                            title={`Delete ${p.name}`}
                            disabled={deletingProductId === p.id}
                            onClick={() => deleteManagedProduct(p)}
                            className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-950 text-rose-300 transition hover:bg-rose-900 active:scale-95 disabled:opacity-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 border-t border-slate-800 px-4 py-3">
                      <button
                        type="button"
                        aria-label={`Decrease stock of ${p.name}`}
                        disabled={busy || !stockManageable || qty <= 0}
                        onClick={() => bumpStock(p, -1)}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-white transition hover:bg-slate-700 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Minus className="h-5 w-5" />
                      </button>
                      <input
                        type="number"
                        min="0"
                        inputMode="numeric"
                        aria-label={`Exact stock quantity for ${p.name}`}
                        disabled={busy || !stockManageable}
                        value={draft !== undefined ? draft : String(qty)}
                        onChange={(e) => setStockDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === 'Enter') saveDraftStock(p); }}
                        className="h-11 w-20 shrink-0 rounded-xl border border-slate-700 bg-slate-950 px-2 text-center text-sm font-black text-white outline-none focus:border-emerald-500 disabled:opacity-50"
                      />
                      <button
                        type="button"
                        aria-label={`Increase stock of ${p.name}`}
                        disabled={busy || !stockManageable}
                        onClick={() => bumpStock(p, 1)}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-white transition hover:bg-slate-700 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Plus className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy || !manageable}
                        onClick={() => saveDraftStock(p)}
                        className="h-11 flex-1 rounded-xl bg-emerald-500 text-xs font-black text-slate-950 transition hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-wait disabled:opacity-60"
                      >
                        {busy ? 'Saving…' : 'Update'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          </div>
        ) : visibleOrders.length === 0 ? (
          <div className="rounded-3xl border border-slate-800 bg-slate-900 p-12 text-center">
            <Package className="mx-auto h-12 w-12 text-slate-600" />
            <h2 className="mt-4 text-lg font-black">
              {tab === 'new' ? 'No orders to pack 🎉' : 'No orders found'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">New orders will appear here instantly.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {visibleOrders.map((order) => {
              const customer = customersById.get(order.user_id);
              const partner = order.delivery_boy_id ? partnersById.get(String(order.delivery_boy_id)) : null;
              const partnerName = order.delivery_boy_id
                ? partner?.name || `Partner ${String(order.delivery_boy_id).slice(0, 8)}`
                : null;
              const partnerPhone = partner?.phone || '';
              const items = normalizeItems(order).map((it) => ({
                ...it,
                image: it.image || (it.productId != null && !Number.isNaN(Number(it.productId)) ? productImageById.get(Number(it.productId)) || '' : ''),
              }));
              const packable = isPackable(order);
              const packing = packingId === order.id;
              const verifiedItems = verifiedItemsByOrder[order.id] || [];
              const allItemsVerified = items.length > 0
                && items.every((_, index) => verifiedItems.some((entry) => entry.index === index));
              const waitingForRider = statusLower(order.status) === 'packed' && !order.delivery_boy_id;
              // Rider-to-store distance — SIRF assigned/home-store context me.
              // Orders pehle hi store_id IN (my stores) se filtered hain + partner
              // sirf tab jab order.delivery_boy_id set ho. Isliye doosre store ka
              // rider / unassigned rider ki location yahan kabhi nahi dikhegi.
              // Stale realtime row (doosre store ki) aa jaye to guard se null.
              const storeRow = order.store_id != null ? stores.find((s) => Number(s.id) === Number(order.store_id)) : stores[0];
              const riderKm = (() => {
                if (!partner || !order.delivery_boy_id) return null;
                if (order.store_id == null || !storeRow || Number(storeRow.id) !== Number(order.store_id)) return null;
                const rLat = numOrNull(partner.current_lat);
                const rLng = numOrNull(partner.current_lng);
                const sLat = numOrNull(storeRow?.latitude);
                const sLng = numOrNull(storeRow?.longitude);
                if (rLat == null || rLng == null || sLat == null || sLng == null) return null;
                return haversineKm(sLat, sLng, rLat, rLng);
              })();
              return (
                <article key={order.id} className="overflow-hidden rounded-3xl border border-slate-800 bg-slate-900">
                  {/* Top row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="text-base font-black">Order #{order.id}</span>
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${statusBadgeCls(order.status)}`}>
                        {prettifyStatus(order.status)}
                      </span>
                    </div>
                    <span className="flex items-center gap-1 text-[11px] text-slate-400">
                      <Clock className="h-3.5 w-3.5" /> {formatDateTime(order.created_at)}
                    </span>
                  </div>

                  <div className="space-y-3 px-4 py-4">
                    {/* Customer */}
                    <div className="flex items-start gap-2.5 text-sm">
                      <User className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <div>
                        <p className="font-bold">{customer?.name || 'Customer'}</p>
                        {customer?.phone && (
                          <p className="flex items-center gap-1 text-xs text-slate-400">
                            <Phone className="h-3 w-3" /> {customer.phone}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-start gap-2.5 text-sm">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <p className="text-xs leading-relaxed text-slate-300">{formatAddress(order.shipping_address)}</p>
                    </div>

                    {/* Items */}
                    <div className="rounded-2xl bg-slate-800/70 p-3">
                      <p className="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-400">
                        Items ({items.reduce((n, it) => n + it.quantity, 0)})
                      </p>
                      <ul className="divide-y divide-slate-700/60">
                        {items.map((it, idx) => (
                          <li key={idx} className="flex items-center gap-2.5 py-1.5 text-xs">
                            {it.image ? (
                              <img
                                src={it.image}
                                alt=""
                                loading="lazy"
                                className="h-10 w-10 shrink-0 rounded-lg bg-slate-700 object-cover"
                                onError={(e) => { try { e.currentTarget.style.display = 'none'; } catch { /* ignore */ } }}
                              />
                            ) : (
                              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-700">
                                <Package className="h-4 w-4 text-emerald-400" />
                              </span>
                            )}
                            <span className="min-w-0 flex-1 truncate font-semibold text-slate-200">
                              {it.name} {it.unit && <span className="font-normal text-slate-500">({it.unit})</span>}
                            </span>
                            <span className="shrink-0 font-black text-slate-100">× {it.quantity}</span>
                            <span className="w-16 shrink-0 text-right font-bold text-slate-300">₹{it.price * it.quantity}</span>
                            {packable && (
                              <button
                                type="button"
                                onClick={() => {
                                  const expected = it.productId != null
                                    ? productBarcodeById.get(Number(it.productId)) || ''
                                    : '';
                                  setScanError('');
                                  if (!expected) {
                                    setVerifiedItemsByOrder((current) => ({
                                      ...current,
                                      [order.id]: [
                                        ...(current[order.id] || []).filter((entry) => entry.index !== idx),
                                        { index: idx, manual: true },
                                      ],
                                    }));
                                    showToast(`${it.name} confirmed (barcode not configured)`);
                                  } else {
                                    setScannerTarget({ orderId: order.id, index: idx, name: it.name, expected });
                                  }
                                }}
                                className={`flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-black transition ${
                                  verifiedItems.some((entry) => entry.index === idx)
                                    ? 'bg-emerald-950 text-emerald-300'
                                    : 'bg-violet-950 text-violet-300 hover:bg-violet-900'
                                }`}
                              >
                                {verifiedItems.some((entry) => entry.index === idx) ? (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                ) : (
                                  <ScanBarcode className="h-3.5 w-3.5" />
                                )}
                                {verifiedItems.some((entry) => entry.index === idx) ? 'Verified' : 'Scan to Verify'}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2 flex items-center justify-between border-t border-slate-700/60 pt-2 text-xs font-black">
                        <span className="flex items-center gap-1 text-slate-300">
                          <IndianRupee className="h-3.5 w-3.5" /> Total ({order.payment_method || 'COD'})
                        </span>
                        <span className="text-base text-emerald-300">₹{order.total_price ?? 0}</span>
                      </div>
                    </div>

                    {/* Partner — realtime accept par turant update hota hai */}
                    <div className="rounded-2xl border border-slate-700/60 bg-slate-800/50 p-3 text-xs">
                      <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-400">
                        <Truck className="h-4 w-4 shrink-0 text-slate-400" />
                        Delivery Partner Assigned
                      </p>
                      {partnerName ? (
                        <div className="mt-1.5 space-y-0.5">
                          <p className="text-sm font-black text-violet-300">{partnerName}</p>
                          {partnerPhone && (
                            <p className="flex items-center gap-1 font-bold text-slate-300">
                              <Phone className="h-3 w-3 text-emerald-400" /> {partnerPhone}
                            </p>
                          )}
                          <p className="font-semibold text-slate-400">
                            Status: <span className="font-black text-emerald-300">{prettifyStatus(order.status)}</span>
                            {riderKm != null && (
                              <span className="font-bold text-slate-500"> · ~{riderKm < 1 ? `${Math.round(riderKm * 1000)} m` : `${riderKm.toFixed(1)} km`} from store</span>
                            )}
                          </p>
                        </div>
                      ) : waitingForRider ? (
                        <p className="mt-1.5 animate-pulse font-black text-amber-300">⌛ Waiting for delivery partner — will auto-assign when a free rider is available</p>
                      ) : (
                        <p className="mt-1.5 font-semibold text-slate-500">Rider not assigned yet</p>
                      )}
                    </div>

                    {/* Pack button */}
                    {packable ? (
                      <button
                        type="button"
                        onClick={() => handlePack(order)}
                        disabled={packing || !allItemsVerified}
                        className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 text-sm font-black text-slate-950 transition hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-500 disabled:opacity-100"
                      >
                        <PackageCheck className="h-5 w-5" />
                        {packing ? 'Packing...' : allItemsVerified ? 'Mark as Packed' : 'Verify all products first'}
                      </button>
                    ) : (
                      <div className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 py-3 text-xs font-black text-slate-400">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        {CLOSED_STATUSES.has(statusLower(order.status)) ? prettifyStatus(order.status) : 'Already packed'}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {confirmOpenStore && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-2xl bg-slate-900 p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-black text-white">Store band karein?</h2>
              <button type="button" onClick={() => setConfirmOpenStore(null)} aria-label="Close">
                <X className="text-slate-400 hover:text-white" />
              </button>
            </div>
            {(() => {
              const count = pendingCountFor(confirmOpenStore.id);
              return (
                <>
                  <p className="mt-3 text-sm font-bold text-slate-200">
                    {confirmOpenStore.store_name || `Store #${confirmOpenStore.id}`} offline ho jayega — customers ko Closed dikhega.
                  </p>
                  <p className="mt-2 rounded-xl bg-slate-800 px-3 py-2 text-xs font-bold text-slate-300">
                    Pending/preparing orders:{' '}
                    <span className={count > 0 ? 'text-amber-300' : 'text-emerald-300'}>{count}</span>
                    {count > 0 ? ' — ye orders phir bhi pack honge.' : ''}
                  </p>
                  <div className="mt-5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmOpenStore(null)}
                      className="flex-1 rounded-xl bg-slate-800 px-4 py-3 text-sm font-black text-slate-200 transition hover:bg-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={openTogglingId === confirmOpenStore.id}
                      onClick={() => toggleStoreOpen(confirmOpenStore, false)}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-3 text-sm font-black text-white transition hover:bg-rose-500 disabled:opacity-60"
                    >
                      {openTogglingId === confirmOpenStore.id ? 'Saving…' : 'Yes, Close Store'}
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {scannerTarget && (
        <BarcodeScannerModal
          title={`Verify ${scannerTarget.name}`}
          hint="Product packet ka barcode camera ke saamne rakho."
          errorText={scanError}
          onDetected={(value) => {
            if (!barcodesMatch(value, scannerTarget.expected)) {
              setScanError('Barcode match nahi hua. Isi product ka barcode scan karo.');
              return;
            }
            setVerifiedItemsByOrder((current) => ({
              ...current,
              [scannerTarget.orderId]: [
                ...(current[scannerTarget.orderId] || []).filter((entry) => entry.index !== scannerTarget.index),
                { index: scannerTarget.index, barcode: value },
              ],
            }));
            setScannerTarget(null);
            setScanError('');
            showToast(`${scannerTarget.name} verified ✅`);
          }}
          onClose={() => {
            setScannerTarget(null);
            setScanError('');
          }}
        />
      )}

      {/* ---- Add/Edit Product Modal — SIRF apne store ke liye ----
          Naya product hamesha manager ke apne store se link hota hai. */}
      {productModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <form
            onSubmit={saveManagedProduct}
            className="grid max-h-[90vh] w-full max-w-2xl gap-3 overflow-y-auto rounded-2xl bg-slate-900 p-6 sm:grid-cols-2"
          >
            <div className="flex items-center justify-between sm:col-span-2">
              <div>
                <h2 className="font-black text-white">
                  {productModal.mode === 'edit' ? `Edit Product — ${productModal.product?.name || ''}` : 'Add Product to My Store'}
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {productModal.mode === 'edit'
                    ? 'Changes sirf tumhare store ke is product par honge.'
                    : 'Ye product automatically tumhare store se linked hoga.'}
                </p>
              </div>
              <button type="button" onClick={() => setProductModal(null)} aria-label="Close">
                <X className="text-slate-400 hover:text-white" />
              </button>
            </div>
            {stores.length > 1 && productModal.mode === 'add' && (
              <label className="text-xs font-bold text-slate-400 sm:col-span-2">
                Store *
                <select
                  required
                  value={productForm.store_id}
                  onChange={(e) => setProductForm({ ...productForm, store_id: e.target.value })}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
                >
                  <option value="">Select store…</option>
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>{s.store_name || `Store #${s.id}`}</option>
                  ))}
                </select>
              </label>
            )}
            <input
              required
              value={productForm.name}
              onChange={(event) => setProductForm({ ...productForm, name: event.target.value })}
              placeholder="name"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
            />
            <label className="text-xs font-bold text-slate-400">
              Category *
              <select
                required
                value={productForm.category}
                onChange={(event) => setProductForm({ ...productForm, category: event.target.value })}
                className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              >
                <option value="">Select category…</option>
                {categories.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
            </label>
            {['unit', 'description'].map((field) => (
              <input
                key={field}
                required
                value={productForm[field]}
                onChange={(event) => setProductForm({ ...productForm, [field]: event.target.value })}
                placeholder={field === 'unit' ? 'unit (e.g. 1 kg)' : field}
                className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
              />
            ))}
            <input
              required
              type="number"
              min="0"
              step="any"
              value={productForm.price}
              onChange={(event) => setProductForm({ ...productForm, price: event.target.value })}
              placeholder="price"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
            />
            <input
              type="number"
              min="0"
              step="any"
              value={productForm.original_price}
              onChange={(event) => setProductForm({ ...productForm, original_price: event.target.value })}
              placeholder="original price (optional)"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
            />
            <input
              type="number"
              min="0"
              value={productForm.stock_quantity}
              onChange={(event) => setProductForm({ ...productForm, stock_quantity: event.target.value })}
              placeholder="stock quantity"
              title="Stock quantity"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
            />
            <input
              type="number"
              min="0"
              value={productForm.low_stock_threshold}
              onChange={(event) => setProductForm({ ...productForm, low_stock_threshold: event.target.value })}
              placeholder="low stock alert at"
              title="Is number se kam hone par Low Stock alert"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500"
            />
            <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
              <label className="flex min-h-[76px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 p-3 text-xs text-slate-400">
                <ImagePlus className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="min-w-0 flex-1">
                  <span className="block font-black text-slate-200">Image {productModal.mode === 'add' ? '*' : '(optional)'}</span>
                  <input
                    required={productModal.mode === 'add' && !productForm.image}
                    type="file"
                    accept="image/*"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      setProductImageFile(file || null);
                      setProductImagePreview(file ? URL.createObjectURL(file) : (productForm.image || ''));
                    }}
                    className="mt-1.5 max-w-full text-slate-300"
                  />
                </span>
              </label>
              <BarcodeField
                value={productForm.barcode_number}
                onChange={(value) => setProductForm({ ...productForm, barcode_number: value })}
                className="sm:col-span-1"
              />
            </div>
            {productImagePreview && (
              <img src={productImagePreview} alt="Preview" className="h-20 w-20 rounded-xl bg-slate-800 object-contain" />
            )}
            <button
              disabled={savingProduct}
              className="rounded-xl bg-emerald-500 p-3 font-black text-slate-950 transition hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-wait disabled:opacity-60 sm:col-span-2"
            >
              {savingProduct ? 'Saving…' : productModal.mode === 'edit' ? 'Save Changes' : 'Add Product'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

export default StoreDashboard;
