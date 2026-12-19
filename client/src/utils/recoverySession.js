// Server-side reset emails carry the tokens in the URL hash
// (#access_token=...&refresh_token=...&type=recovery), but the browser
// Supabase client uses flowType 'pkce' and ignores such links. This helper
// reads the URL early and establishes a session from whatever Supabase
// actually handed us (hash tokens, an OAuth ?code=, or an existing session).
export async function recoverSessionFromUrl(supabaseClient) {
  if (typeof window === 'undefined') {
    return { ok: true, session: null };
  }

  const cleanUrl = () => {
    const url = new URL(window.location.href);
    url.hash = '';
    url.search = '';
    window.history.replaceState({}, document.title, url.toString());
  };

  // (a) Read the hash BEFORE anything else touches it. A recovery link that
  // is expired/used carries error_code (e.g. otp_expired) or error_description.
  const hash = window.location.hash;
  if (hash) {
    const hashParams = new URLSearchParams(hash.replace(/^#/, ''));
    const errorCode = String(hashParams.get('error_code') || '').toLowerCase();
    const errorDescription = hashParams.get('error_description');
    if (errorCode || errorDescription) {
      return { ok: false, reason: 'expired' };
    }

    // (b) Implicit PKCE link: full tokens in the hash. Replay them into a
    // session, then scrub the URL so the tokens do not stay in the history.
    const accessToken = hashParams.get('access_token');
    const refreshToken = hashParams.get('refresh_token');
    if (accessToken && refreshToken) {
      const { error } = await supabaseClient.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      cleanUrl();
      if (error) return { ok: false, reason: 'expired' };
      return { ok: true, session: null };
    }
  }

  // (c) PKCE OAuth flow passes a ?code= in the query string. Exchange it for
  // a session, then scrub the URL.
  const search = window.location.search;
  if (search) {
    const code = new URLSearchParams(search).get('code');
    if (code) {
      const { data, error } = await supabaseClient.auth.exchangeCodeForSession(code);
      cleanUrl();
      if (error) return { ok: false, reason: 'expired' };
      return { ok: true, session: data?.session ?? null };
    }
  }

  // (d) No token in the URL — fall back to whatever session exists already.
  const { data } = await supabaseClient.auth.getSession();
  return { ok: Boolean(data?.session), session: data?.session ?? null };
}

export default recoverSessionFromUrl;
