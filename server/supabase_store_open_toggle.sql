-- ============================================================================
-- SUPERCART — STORE OPEN/CLOSED TOGGLE SYSTEM
-- Copy & paste this entire file into the Supabase SQL Editor and click RUN.
-- Ye script idempotent hai (dobara RUN karne par error nahi dega).
--
-- GOAL: Store owner apna store Online/Offline kare, customers ko Open/Closed
--       dikhe, aur Admin saare stores ya koi ek store force-close kare.
--
-- DESIGN:
--   stores.is_open            -> owner ka switch (true = open)
--   stores.admin_force_closed -> admin override (true = bnd kuch bhi ho)
--   stores.closed_reason      -> admin ka reason (force close par)
--   store_settings.all_stores_closed -> global master switch
--
--   Effective status = is_open AND (NOT admin_force_closed) AND (NOT all_stores_closed)
--
-- Owner only RPCs (set_my_store_open) se apna store badal sakta hai; direct
-- stores UPDATE RLS se blocked hai (sirf is_admin() write kar sakta hai).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. STORES — naye columns (if not exists)
-- ---------------------------------------------------------------------------
ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS is_open BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS admin_force_closed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS closed_reason TEXT;

COMMENT ON COLUMN public.stores.is_open IS 'Owner ka Online/Offline switch (true = open)';
COMMENT ON COLUMN public.stores.admin_force_closed IS 'Admin override — true hone par store hamesha closed';
COMMENT ON COLUMN public.stores.closed_reason IS 'Admin ke force-close ka reason (display ke liye)';

-- ---------------------------------------------------------------------------
-- 2. GLOBAL MASTER SWITCH — pehle se maujooda store_settings table (is_online
--    wali) me `all_stores_closed` column add karo. Ye existing settings table
--    hai, isliye nayi alag table nahi banate.
-- ---------------------------------------------------------------------------
ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS all_stores_closed BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- 3. store_is_open(store_row) — effective open/closed computation
--    Usage: SELECT public.store_is_open((SELECT s FROM stores s WHERE id=1));
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.store_is_open(store_row public.stores)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT (store_row.is_open = true)
       AND (store_row.admin_force_closed = false)
       AND (NOT COALESCE(
            (SELECT all_stores_closed FROM public.store_settings ORDER BY id LIMIT 1),
            false
       ))
$$;

-- ---------------------------------------------------------------------------
-- 4. RPC: set_my_store_open(p_store_id, p_open) — OWNER hi call kar sakta hai
--    SECURITY DEFINER = RLS bypass (isliye owner check YAHAN manual hai).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_my_store_open(
    p_store_id BIGINT,
    p_open BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_admin_force BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    -- Owner check: auth.uid() isi store ka store_staff link ho.
    IF NOT EXISTS (
        SELECT 1 FROM public.store_staff
        WHERE store_id = p_store_id AND user_id = v_uid
    ) THEN
        RAISE EXCEPTION 'You are not the owner of this store';
    END IF;

    SELECT admin_force_closed INTO v_admin_force
    FROM public.stores WHERE id = p_store_id;

    IF v_admin_force = true AND p_open = true THEN
        RAISE EXCEPTION 'Admin ne aapka store band kiya hai';
    END IF;

    -- Sirf is_open update (kisi aur column ko haath nahi).
    UPDATE public.stores SET is_open = p_open WHERE id = p_store_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_my_store_open(BIGINT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_my_store_open(BIGINT, BOOLEAN) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC: admin_set_store_force_closed — ADMIN (is_admin) hi call kar sakta hai
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_store_force_closed(
    p_store_id BIGINT,
    p_closed BOOLEAN,
    p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    UPDATE public.stores
    SET admin_force_closed = p_closed,
        closed_reason = CASE WHEN p_closed THEN COALESCE(p_reason, 'Admin closed this store') ELSE NULL END
    WHERE id = p_store_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_store_force_closed(BIGINT, BOOLEAN, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_store_force_closed(BIGINT, BOOLEAN, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. RPC: admin_set_all_stores_closed — ADMIN master switch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_all_stores_closed(
    p_closed BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_id BIGINT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    SELECT id INTO v_id FROM public.store_settings ORDER BY id LIMIT 1;

    IF v_id IS NULL THEN
        INSERT INTO public.store_settings (all_stores_closed) VALUES (p_closed);
    ELSE
        UPDATE public.store_settings SET all_stores_closed = p_closed WHERE id = v_id;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_all_stores_closed(BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_all_stores_closed(BOOLEAN) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. RLS — owner SIRF RPC se badal sake, direct UPDATE na kar sake.
--    Matjooda `stores` policies (supabase_multi_store.sql):
--      - "Allow public read on stores"  : SELECT USING (true)
--      - "Admin full access on stores"  : FOR ALL USING (is_admin())
--    Iska matlab: non-admin (owner) direct UPDATE/INSERT kabhi nahi kar sakta
--    (koi UPDATE policy nahi hai), yani owner sirf RPC se is_open badla sakta
--    hai. Ye already safe hai, isliye hum koi policy tod nahi rahe.
--    Sirf clarity ke liye: agar kabhi koi owner-UPDATE policy bani ho to ye
--    note enforce karta hai ki admin_force_closed/is_open sirf RPC se jaye.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 8. REALTIME — stores table realtime pehle se on hai (supabase_multi_store.sql
--    me REPLICA IDENTITY FULL + publication add). Idempotent re-ensure:
-- ---------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'stores'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.stores;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'store_settings'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.store_settings;
    END IF;
END $$;

-- ============================================================================
-- VERIFY (RUN ke baad Supabase me ye queries chalao)
-- ============================================================================
-- SELECT id, store_name, is_open, admin_force_closed, closed_reason FROM public.stores;
-- SELECT id, is_online, all_stores_closed FROM public.store_settings;
-- SELECT public.store_is_open((SELECT s FROM public.stores s WHERE id = 1));
-- SELECT public.set_my_store_open(1, false);   -- owner (store_staff linked) se
-- SELECT public.admin_set_store_force_closed(1, true, 'Routine maintenance');
-- SELECT public.admin_set_all_stores_closed(true);
