import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  MapPin,
  Navigation,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
  X,
} from 'lucide-react';
import ProductCard from '../components/grocery/ProductCard';
import ProductCardSkeleton from '../components/grocery/ProductCardSkeleton';
import OfferCarousel from '../components/home/OfferCarousel';
import LoadingState, { OfflineNotice } from '../components/layout/LoadingState';
import { fetchProducts, PRODUCT_FETCH_TIMEOUT_MS, BACKEND_WAKE_HINT_MS } from '../services/api';
import { supabase } from '../config/supabase';
import { useStore } from '../context/StoreContext';
import { useAuth } from '../context/AuthContext';

const Home = ({ searchQuery, selectedCategory, setSelectedCategory }) => {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Render free-tier sleep: 8s+ lage to "server waking" message, 60s+ lage
  // (ya fetch timeout throw kare) to manual retry button.
  const [waking, setWaking] = useState(false);
  const [fetchTimedOut, setFetchTimedOut] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const requestIdRef = useRef(0);
  const [usedOfflineFallback, setUsedOfflineFallback] = useState(false);
  const {
    isOnline,
    nearestStore,
    serviceable,
    hasLocation,
    locationChecked,
    nearestLoading,
    gpsLoading,
    gpsError,
    requestGpsLocation,
    refreshNearestStore,
    isStoreOpen,
  } = useStore();
  const outOfService = hasLocation && locationChecked && !nearestLoading && serviceable === false;
  const servingStore = hasLocation && serviceable === true ? nearestStore : null;
  // Serving store ka effective open/closed status (owner toggle / admin force-close /
  // global master switch se). Closed ho to ordering band + banner dikhega.
  const servingStoreClosed = servingStore && isStoreOpen(servingStore.id) === false;
  // Google OAuth ke baad AuthContext yahan one-shot notice deta hai
  // ("Welcome Back!" / naye account ka welcome / account-link conflict).
  const { authNotice, clearAuthNotice } = useAuth();
  useEffect(() => {
    if (!authNotice) return undefined;
    const t = window.setTimeout(() => clearAuthNotice(), 8000);
    return () => window.clearTimeout(t);
  }, [authNotice, clearAuthNotice]);

  // Search ko debounce karo — har keystroke par API hit se glitch hota tha
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchQuery || ''), 400);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  // Fetch products from backend API when category/debounced-search changes.
  // Cold-start UX: BACKEND_WAKE_HINT_MS baad "server waking" message,
  // PRODUCT_FETCH_TIMEOUT_MS baad retry button (stale-request guard ke saath).
  useEffect(() => {
    let isMounted = true;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const stillCurrent = () => isMounted && requestIdRef.current === requestId;

    const wakeTimer = window.setTimeout(() => {
      if (stillCurrent()) setWaking(true);
    }, BACKEND_WAKE_HINT_MS);
    const timeoutTimer = window.setTimeout(() => {
      // Safety net: 60s tak jawab na aaye to loader ke andar hi retry
      // button dikhao (loading true rehta hai taaki "No items" screen na aaye).
      if (stillCurrent()) setFetchTimedOut(true);
    }, PRODUCT_FETCH_TIMEOUT_MS);

    const loadProducts = async () => {
      // Pehle se products hain to full-screen loader mat dikhao (glitch kam hoga)
      if (products.length === 0) setLoading(true);
      else setLoading(true);
      setWaking(false);
      setFetchTimedOut(false);
      setError('');
      setUsedOfflineFallback(false);
      try {
        const apiData = await fetchProducts(
          selectedCategory === 'all' ? '' : selectedCategory,
          debouncedSearch,
          { storeId: servingStore?.id },
        );

        if (!stillCurrent()) return;
        window.clearTimeout(wakeTimer);
        window.clearTimeout(timeoutTimer);
        if (Array.isArray(apiData)) {
          // Normalize fields between Supabase snake_case and frontend camelCase
          const normalized = apiData.map((item) => ({
            id: item.id || item._id,
            name: item.name,
            category: item.category,
            categoryName: item.category,
            price: Number(item.price),
            originalPrice: Number(item.original_price || item.originalPrice || item.price),
            unit: item.unit,
            image: item.image,
            rating: Number(item.rating || 4.5),
            reviewsCount: Number(item.reviews_count || item.reviewsCount || 40),
            badge: item.badge || '',
            // Real-time stock: available qty clearly dikhao (null = legacy/unknown).
            // Canonical: stock_quantity / is_in_stock / low_stock_threshold.
            stock: item.stock_quantity ?? item.stock ?? null,
            stock_quantity: item.stock_quantity ?? item.stock ?? null,
            in_stock: item.is_in_stock ?? item.in_stock ?? null,
            is_in_stock: item.is_in_stock ?? item.in_stock ?? null,
            low_stock_threshold: item.low_stock_threshold ?? 5,
            inStock: (item.is_in_stock ?? item.in_stock ?? item.inStock ?? true) !== false && !((item.stock_quantity ?? item.stock) != null && Number(item.stock_quantity ?? item.stock) <= 0),
            description: item.description,
            // Every product belongs to exactly one store.
            store_id: item.store_id ?? item.storeId,
          }));
          setProducts(normalized);
          setFetchTimedOut(false);
          setUsedOfflineFallback(apiData.length > 0 && apiData.every((item) => String(item.id || '').startsWith('p')));
        } else {
          setProducts([]);
          setError('Products could not be loaded. Please make sure the backend server is running.');
        }
      } catch (err) {
        // Backend 60s timeout / Supabase dono fail — retry wala clear message.
        if (!stillCurrent()) return;
        window.clearTimeout(wakeTimer);
        window.clearTimeout(timeoutTimer);
        setProducts([]);
        if (err?.isTimeout) {
          setFetchTimedOut(true);
          setError(
            'Server start hone me zyada waqt le raha hai. Hamara free server idle rehne par so jata hai — pehli baar 30-60 second lag sakte hain. Thoda ruk kar dubara try karein.',
          );
        } else {
          setError('Products could not be loaded. Please make sure the backend server is running.');
        }
      } finally {
        if (stillCurrent()) {
          setLoading(false);
          setWaking(false);
        }
      }
    };

    loadProducts();
    return () => {
      isMounted = false;
      window.clearTimeout(wakeTimer);
      window.clearTimeout(timeoutTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCategory, debouncedSearch, retryKey, servingStore?.id]);

  // Real-time stock: kisi aur user ke order se stock ghate to grid turant
  // update ho (page reload nahi). Sirf stock fields patch hote hain —
  // filter/order/cart logic untouched.
  useEffect(() => {
    const channel = supabase
      .channel('products-stock-live')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'products' }, (payload) => {
        const next = payload.new;
        if (!next || next.id == null) return;
        // eslint-disable-next-line no-console
        console.info('[stock] live update product', next.id, '->', next.stock_quantity ?? next.stock);
        const sq = next.stock_quantity ?? next.stock;
        const flag = next.is_in_stock ?? next.in_stock;
        setProducts((prev) =>
          prev.map((p) =>
            String(p.id) === String(next.id)
              ? {
                  ...p,
                  stock: sq ?? p.stock,
                  stock_quantity: sq ?? p.stock_quantity,
                  in_stock: flag ?? p.in_stock,
                  is_in_stock: flag ?? p.is_in_stock,
                  low_stock_threshold: next.low_stock_threshold ?? p.low_stock_threshold,
                  inStock:
                    (flag ?? p.in_stock ?? true) !== false &&
                    !(sq != null && Number(sq) <= 0),
                }
              : p,
          ),
        );
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  // Client side fallback filter for instant responsiveness (raw query se turant filter)
  const filteredProducts = useMemo(() => {
    return products.filter((product) => {
      const matchesCategory =
        selectedCategory === 'all' ||
        product.category.toLowerCase().includes(selectedCategory.toLowerCase()) ||
        (product.categoryName && product.categoryName.toLowerCase().includes(selectedCategory.toLowerCase()));

      const matchesSearch =
        !searchQuery ||
        product.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        product.category.toLowerCase().includes(searchQuery.toLowerCase());

      return matchesCategory && matchesSearch;
    });
  }, [products, selectedCategory, searchQuery]);

  // Multi-store filter: store mil gaya to SIRF usi store ke products dikhao.
  // Location unknown ho to products hide rakho; user ko kisi doosre store ka
  // inventory kabhi nahi dikhna chahiye.
  const storeProducts = useMemo(() => {
    if (!servingStore) return [];
    return filteredProducts.filter(
      (product) => String(product.store_id) === String(servingStore.id),
    );
  }, [filteredProducts, servingStore]);

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      {(!isOnline || servingStoreClosed) && (
        <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm font-bold text-amber-900" role="status">
            {servingStoreClosed ? 'Yah store abhi band hai — baad me wapas aayen' : 'Store is currently closed, please check back later'}
          </div>
        </div>
      )}
      {/* Google login/signup ke baad one-shot notice (Welcome Back! / conflict) */}
      {authNotice && (
        <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div
            className={`flex items-center justify-center gap-3 rounded-2xl border px-4 py-3 text-center text-sm font-bold ${authNotice.type === 'error' ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}
            role="status"
          >
            <span>{authNotice.message}</span>
            <button
              type="button"
              onClick={clearAuthNotice}
              aria-label="Dismiss notification"
              className="rounded-full p-1 transition hover:bg-black/5"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
      {/* Multi-store: area serviceable nahi — ordering band, sirf browsing */}
      {outOfService && (
        <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-4 text-center shadow-xs" role="alert">
            <p className="text-sm font-black text-rose-800">
              Sorry, we don't deliver to your area yet
            </p>
            <p className="mt-1 text-xs font-semibold text-rose-600">
              You can keep browsing, but you can't place an order from this location.
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={requestGpsLocation}
                disabled={gpsLoading}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-bold text-white transition hover:bg-rose-700 active:scale-95 disabled:opacity-60"
              >
                <Navigation className="h-3.5 w-3.5" />
                {gpsLoading ? 'Getting location...' : 'Try my current location'}
              </button>
              <button
                type="button"
                onClick={refreshNearestStore}
                className="inline-flex min-h-[40px] items-center rounded-xl border border-rose-300 bg-white px-4 text-xs font-bold text-rose-700 transition hover:bg-rose-100 active:scale-95"
              >
                Check again
              </button>
            </div>
            {gpsError && <p className="mt-2 text-[11px] font-bold text-rose-600">{gpsError}</p>}
          </div>
        </div>
      )}
      {/* Location hi set nahi — nearest store check ke liye nudge */}
      {!hasLocation && (
        <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-center text-xs font-bold text-sky-900" role="status">
            <MapPin className="h-4 w-4 shrink-0" />
            <span>Select your delivery location from the header above to see products from the nearest store</span>
          </div>
        </div>
      )}
      {/* Offer banners (auto-sliding carousel) */}
      <OfferCarousel />

      {/* Products Grid Section */}
      <section id="products" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 scroll-mt-48">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-emerald-600" />
            <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
              {searchQuery ? `Search Results for "${searchQuery}"` : 'Popular & Fresh Items'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {(nearestLoading || gpsLoading) && hasLocation && (
              <span className="text-xs font-bold text-emerald-600">Finding nearest store...</span>
            )}
            {loading && <span className="text-xs font-bold text-emerald-600">Updating...</span>}
          </div>
        </div>

        {/* Out-of-service: products/order hide, sirf ye message */}
        {outOfService ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto my-8 shadow-xs">
            <div className="w-16 h-16 bg-rose-50 rounded-full flex items-center justify-center text-rose-500 mx-auto mb-4">
              <MapPin className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Sorry, we don't deliver to your area yet</h3>
            <p className="text-xs text-slate-500 mt-1 mb-6">
              We are coming to your area soon. Until then, you can browse products.
            </p>
            <button
              onClick={() => {
                setSelectedCategory('all');
              }}
              className="px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl shadow-xs transition"
            >
              Browse Products
            </button>
          </div>
        ) : (
        <>
        {/* Empty Search / Filter State */}
        {loading && products.length === 0 ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4 sm:gap-6">
              {Array.from({ length: 10 }).map((_, i) => (
                <ProductCardSkeleton key={i} />
              ))}
            </div>
            {fetchTimedOut && (
              <div className="flex justify-center mt-6">
                <button
                  type="button"
                  onClick={() => setRetryKey((k) => k + 1)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-emerald-600 px-5 text-xs font-bold text-white transition hover:bg-emerald-700 active:scale-95"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Dubara try karein (Try Again)
                </button>
              </div>
            )}
          </>
        ) : error ? (
          <div className="bg-red-50 rounded-3xl border border-red-200 p-8 text-center max-w-lg mx-auto my-8">
            <h3 className="text-lg font-bold text-red-800">
              {fetchTimedOut ? 'Server ko start hone me time lag raha hai' : 'Unable to load products'}
            </h3>
            <p className="text-sm text-red-700 mt-2">{error}</p>
            <button
              type="button"
              onClick={() => setRetryKey((k) => k + 1)}
              className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-bold text-white transition hover:bg-red-700 active:scale-95"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Dubara try karein (Try Again)
            </button>
          </div>
        ) : storeProducts.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center max-w-md mx-auto my-8 shadow-xs">
            <div className="w-16 h-16 bg-emerald-50 rounded-full flex items-center justify-center text-emerald-600 mx-auto mb-4">
              <ShoppingBag className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">No grocery items found</h3>
            <p className="text-xs text-slate-500 mt-1 mb-6">
              We couldn't find any products matching your search or category filter.
            </p>
            <button
              onClick={() => {
                setSelectedCategory('all');
              }}
              className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition"
            >
              View All Products
            </button>
          </div>
        ) : (
          /* Products Grid */
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4 sm:gap-6">
            {storeProducts.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        )}
        </>
        )}
        {usedOfflineFallback && <OfflineNotice />}
      </section>
    </div>
  );
};

export default Home;
