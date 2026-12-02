-- SUPERCART — public.update_my_phone
-- ---------------------------------------------------------------
-- Customer apni hi row ka phone badal sakta hai, aur kuch nahi.
--
-- KAB chahiye? users ki RLS UPDATE policy agar sirf kuch columns / koi
-- khas shart allow kare (ya deploy ke dauran tighter ho jaye), to client
-- ka direct `.update({ phone })` bhi RLS se ruk sakta hai. Yeh SECURITY
-- DEFINER RPC sirf phone column badalta hai — role / verified / location
-- jaise koi doosra column client kabhi nahi badal sakta.
--
-- !! Supabase me chalane se pehle backup lein. !!
-- (Chalane ke baad client me sh line swap karo:
--    supabase.from('users').update({ phone }).eq('id', user.id)
--    -> supabase.rpc('update_my_phone', { p_phone: clean })
-- )

CREATE OR REPLACE FUNCTION public.update_my_phone(p_phone TEXT)
RETURNS TABLE (id UUID, phone TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Sirf logged-in user.
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- 10 digits ka Bharatiya mobile: 6-9 se shuru.
  IF p_phone IS NULL OR p_phone !~ '^[6-9][0-9]{9}$' THEN
    RAISE EXCEPTION 'Invalid phone number';
  END IF;

  RETURN QUERY
  UPDATE public.users
     SET phone = p_phone
   WHERE id = auth.uid()
   RETURNING id, phone;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No matching user row';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_phone(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_my_phone(TEXT) TO authenticated;
