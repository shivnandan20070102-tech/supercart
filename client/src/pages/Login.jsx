import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShoppingBag,
  Mail,
  User,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { isRateLimitMessage } from '../utils/rateLimit';
import { supabase } from '../config/supabase';

// Google G Logo SVG Component
const GoogleIcon = () => (
  <svg className="w-5 h-5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
  </svg>
);

const RESEND_COOLDOWN = 60;

// Friendly customer-facing OTP errors — raw Supabase messages never shown.
const toFriendlyOtpError = (err) => {
  const raw = String(err?.message || '');
  const lower = raw.toLowerCase();
  if (isRateLimitMessage(raw) || /rate limit|too many|over_email_send_rate_limit|429/i.test(lower)) {
    return 'Please try again in a while.';
  }
  if (/expired|invalid|wrong|otp|token|failed to find|matched|not found/i.test(lower)) {
    return 'Code is wrong or expired, please request a new one.';
  }
  if (/failed to fetch|networkerror|load failed|connection|envelope/i.test(lower) || err instanceof TypeError) {
    return 'Network error. Please check your connection and try again.';
  }
  return raw || 'Something went wrong. Please try again.';
};

const Login = () => {
  const [step, setStep] = useState('email'); // 'email' | 'code' | 'name'
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [justVerified, setJustVerified] = useState(false);
  const codeInputRef = useRef(null);
  const navigate = useNavigate();
  const { user, loading: authLoading, updateProfile, sendEmailOtp, verifyEmailOtp, signInWithGoogle } = useAuth();

  // Resend cooldown countdown.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  // Autofocus the code input when entering the code step.
  useEffect(() => {
    if (step === 'code') codeInputRef.current?.focus();
  }, [step]);

  const handleSendCode = useCallback(async (e) => {
    if (e) e.preventDefault();
    setMessage('');
    setErrorMsg('');
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    setLoading(true);
    const res = await sendEmailOtp(email.trim());
    setLoading(false);
    if (!res.success) {
      setErrorMsg(toFriendlyOtpError(res.message));
      return;
    }
    setCode('');
    setStep('code');
    setCooldown(RESEND_COOLDOWN);
    setMessage('A 6-digit verification code has been sent to your email.');
  }, [email, sendEmailOtp]);

  const handleVerify = useCallback(async () => {
    if (code.length !== 6) return;
    setMessage('');
    setErrorMsg('');
    setLoading(true);
    const res = await verifyEmailOtp(email.trim(), code);
    setLoading(false);
    if (!res.success) {
      setErrorMsg(toFriendlyOtpError(res.message));
      return;
    }
    // Session/profile is loaded by AuthContext via onAuthStateChange.
    setJustVerified(true);
  }, [code, email, verifyEmailOtp]);

  // Auto-submit as soon as 6 digits are entered.
  useEffect(() => {
    if (step === 'code' && code.length === 6) handleVerify();
  }, [code, step, handleVerify]);

  const handleResend = useCallback(async () => {
    if (cooldown > 0) return;
    setMessage('');
    setErrorMsg('');
    setLoading(true);
    const res = await sendEmailOtp(email.trim());
    setLoading(false);
    if (!res.success) {
      setErrorMsg(toFriendlyOtpError(res.message));
      return;
    }
    setCooldown(RESEND_COOLDOWN);
    setMessage('A new code has been sent.');
  }, [cooldown, email, sendEmailOtp]);

  const handleSaveName = useCallback(async (e) => {
    e.preventDefault();
    setMessage('');
    setErrorMsg('');
    if (!name.trim()) {
      setErrorMsg('Please enter your name.');
      return;
    }
    setLoading(true);
    const res = await updateProfile({
      name: name.trim(),
      email: user?.email || email,
      phone: user?.phone || '',
      location: user?.location || '',
    });
    setLoading(false);
    if (!res.success) {
      setErrorMsg(toFriendlyOtpError(res.message || 'Could not save your name.'));
      return;
    }
    navigate('/', { replace: true });
  }, [name, updateProfile, user, email, navigate]);

  const handleGoogleLogin = useCallback(async () => {
    setGoogleLoading(true);
    setErrorMsg('');
    setMessage('');
    try {
      const result = await signInWithGoogle('login');
      if (result.success) {
        // Real Google OAuth redirect reloads the page automatically.
      } else {
        setErrorMsg(result.message || 'Google sign-in failed. Please try again or enable it in Supabase dashboard.');
      }
    } catch (err) {
      setErrorMsg('Google login error: ' + err.message);
    } finally {
      setGoogleLoading(false);
    }
  }, [signInWithGoogle]);

  // After verification: if the new user has no real name, prompt for one;
  // otherwise redirect existing customers home (same behaviour as before).
  useEffect(() => {
    if (authLoading || !user) return;
    if (step === 'name') return;
    if (justVerified) {
      const localPart = user.email?.split('@')[0] || '';
      const hasRealName = !!(user.name && user.name.trim() && user.name.trim() !== localPart);
      if (!hasRealName) {
        setStep('name');
        setJustVerified(false);
        return;
      }
      setJustVerified(false);
    }
    let active = true;
    const redirectCustomer = async () => {
      const { data: profile, error } = await supabase
        .from('users')
        .select('role')
        .eq('id', user.id)
        .maybeSingle();
      if (!active) return;
      if (!error && profile?.role === 'customer') {
        navigate('/', { replace: true });
      } else {
        await supabase.auth.signOut();
      }
    };
    redirectCustomer();
    return () => { active = false; };
  }, [authLoading, user, step, justVerified, navigate]);

  const resetToEmail = () => {
    setStep('email');
    setCode('');
    setMessage('');
    setErrorMsg('');
  };

  const emailValid = /^\S+@\S+\.\S+$/.test(email.trim());

  return (
    <div className="min-h-[85vh] flex items-center justify-center px-4 py-12 bg-slate-50">
      <div className="bg-white w-full max-w-md rounded-3xl border border-slate-200/80 p-8 sm:p-10 shadow-xl relative overflow-hidden">

        {/* Top Color Decoration */}
        <div className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600"></div>

        {/* Brand Header */}
        <div className="text-center mb-8">
          <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-inner">
            <ShoppingBag className="w-7 h-7" />
          </div>
          <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            {step === 'name' ? 'Your name' : 'Welcome Back!'}
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {step === 'email' && 'Login with your email — password not needed'}
            {step === 'code' && 'Enter the code we emailed you'}
            {step === 'name' && 'Tell us your name to finish setting up'}
          </p>
        </div>

        {/* Feedback Alerts */}
        {message && (
          <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{message}</span>
          </div>
        )}
        {errorMsg && (
          <div role="alert" className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {step === 'email' && (
          <>
            {/* Continue with Google */}
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={googleLoading}
              className="w-full flex items-center justify-center gap-3 py-3 px-4 border-2 border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/50 rounded-2xl text-sm font-bold text-slate-700 transition-all duration-200 cursor-pointer disabled:opacity-70 group mb-2"
            >
              {googleLoading ? (
                <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              ) : (
                <GoogleIcon />
              )}
              <span className="group-hover:text-emerald-700 transition">
                {googleLoading ? 'Choosing your email...' : 'Continue with Google'}
              </span>
            </button>
            <p className="text-[11px] text-slate-400 text-center mb-5">
              Apna Google email choose karo — password dobara nahi mangega
            </p>

            {/* Divider */}
            <div className="flex items-center gap-3 mb-5">
              <div className="flex-1 h-px bg-slate-200"></div>
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">or with email</span>
              <div className="flex-1 h-px bg-slate-200"></div>
            </div>

            {/* Step 1: Email */}
            <form onSubmit={handleSendCode} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Email Address</label>
                <div className="relative">
                  <input
                    type="email"
                    name="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value.replace(/[\\\s]/g, ''))}
                    placeholder="name@example.com"
                    required
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 outline-none transition"
                  />
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !emailValid}
                className="w-full mt-2 py-3.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-75 active:scale-98 text-white text-xs font-bold rounded-2xl transition shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : (<><span>Send Code</span><ArrowRight className="w-4 h-4" /></>)}
              </button>
            </form>
          </>
        )}

        {step === 'code' && (
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700">Enter 6-digit code</label>
                <span className="text-[11px] text-slate-400 truncate max-w-[55%]">{email}</span>
              </div>
              <div className="relative">
                <input
                  ref={codeInputRef}
                  type="tel"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="······"
                  className="w-full text-center text-xl tracking-[0.5em] pl-10 pr-10 py-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 outline-none transition"
                />
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              </div>
              <p className="text-[11px] text-slate-400 mt-2">
                Code is valid for a few minutes. Didn't get it? Resend below.
              </p>
            </div>

            <button
              type="button"
              onClick={handleVerify}
              disabled={loading || code.length !== 6}
              className="w-full mt-2 py-3.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-75 active:scale-98 text-white text-xs font-bold rounded-2xl transition shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : (<><span>Verify</span><ArrowRight className="w-4 h-4" /></>)}
            </button>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={resetToEmail}
                className="text-xs font-semibold text-emerald-600 hover:underline cursor-pointer"
              >
                Change email
              </button>
              <button
                type="button"
                onClick={handleResend}
                disabled={cooldown > 0 || loading}
                className="text-xs font-semibold text-emerald-600 hover:underline disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                {cooldown > 0 ? `Resend code (${cooldown}s)` : 'Resend code'}
              </button>
            </div>
          </div>
        )}

        {step === 'name' && (
          <form onSubmit={handleSaveName} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Your Name</label>
              <div className="relative">
                <input
                  type="text"
                  value={name}
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Rohan Sharma"
                  required
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 outline-none transition"
                />
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-75 active:scale-98 text-white text-xs font-bold rounded-2xl transition shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : (<><span>Continue</span><ArrowRight className="w-4 h-4" /></>)}
            </button>
          </form>
        )}

        {/* Security badge */}
        <div className="mt-4 pt-4 border-t border-slate-100 flex items-center justify-center">
          <span className="text-[10px] text-slate-400 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> 100% Secure
          </span>
        </div>

      </div>
    </div>
  );
};

export default Login;
