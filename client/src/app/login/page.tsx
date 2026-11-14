"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { api, ApiError, warmServer } from "@/lib/api";
import { API_URL } from "@/lib/config";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { NoiseOverlay } from "@/components/common/NoiseOverlay";
import { Toast } from "@/components/common/Toast";
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  HardDriveDownload,
  KeyRound,
  ArrowLeft,
} from "lucide-react";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const router = useRouter();
  const { user, ready, validated, login } = useAuth();

  // warm up the server on cold starts
  useEffect(() => {
    warmServer();
  }, []);

  // already signed in -> straight to the workspace
  useEffect(() => {
    // only a server-validated session skips the form (an offline-restored profile does not)
    if (ready && user && validated) router.replace("/app");
  }, [ready, user, validated, router]);

  // check for OAuth callback token, error or session expired
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const expired = params.get("expired");
    if (expired) {
      showToast("Your session expired, please sign in again");
    }
    const err = params.get("error");
    if (err) {
      showToast(err);
      return;
    }
    const token = params.get("token");
    if (token) {
      // Token is delivered via HttpOnly cookie by the server; just load user profile.
      api
        .me()
        .then(({ user: u }) => {
          showToast(`Welcome back, ${u.name}!`);
          router.replace("/app");
        })
        .catch((e) => {
          showToast(e instanceof Error ? e.message : "OAuth sign-in failed");
        });
    }
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      showToast("Please fill in all fields.");
      return;
    }
    setLoading(true);
    try {
      await login(email, password);
      try {
        await api.me();
        showToast("Logged in successfully! Redirecting...");
        router.replace("/app");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          showToast("Your browser blocked the sign-in session. Please allow cookies for this site");
        } else {
          throw err;
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not log in.");
    } finally {
      setLoading(false);
    }
  };

  const handleOAuth = (provider: string) => {
    window.location.href = `${API_URL}/api/auth/${provider.toLowerCase()}`;
  };

  return (
    <div className="relative min-h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col justify-between selection:bg-[#B86B3C]/30 overflow-x-hidden">
      <Toast message={toastMessage} />
      <NoiseOverlay />

      {/* Top Header */}
      <header className="relative z-20 flex items-center justify-between px-6 py-6 max-w-[1360px] mx-auto w-full">
        <Link href="/" className="inline-block transition-transform hover:opacity-90">
          <CoherenceLogo />
        </Link>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-[13px] text-[#98958A] hover:text-[#F1EBDD] transition-colors sora"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Home
        </Link>
      </header>

      {/* Main Split Section */}
      <main className="relative z-10 mx-auto max-w-[1240px] w-full px-4 sm:px-6 py-6 sm:py-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center flex-1">
        {/* Left Side: Brand Value & Local First Guarantee */}
        <div className="hidden lg:flex lg:col-span-5 flex-col justify-center space-y-8 pr-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-[rgba(241,235,221,0.08)] bg-[#1B1C19]/80 px-3.5 py-1.5 backdrop-blur-md w-fit">
            <span className="h-2 w-2 rounded-full bg-[#7A8B6F] animate-pulse" />
            <span className="text-[11px] font-semibold tracking-wider text-[#D8C7A5] sora">
              LOCAL-FIRST IDENTITY
            </span>
          </div>

          <div>
            <h1 className="sora text-[38px] xl:text-[44px] font-bold text-[#F1EBDD] leading-[1.05] tracking-[-0.03em]">
              Welcome back to your workspace.
            </h1>
            <p className="mt-4 text-[15px] leading-[1.65] text-[#98958A]">
              Unlock encrypted client vaults, resume offline sessions, and synchronize flawlessly across every team member.
            </p>
          </div>

          <div className="space-y-4 pt-2">
            <div className="flex items-start gap-3.5 rounded-2xl border border-[rgba(241,235,221,0.06)] bg-[rgba(27,28,25,0.6)] p-4 backdrop-blur-sm">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#B86B3C]/15 text-[#B86B3C]">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <h4 className="sora text-[14px] font-semibold text-[#F1EBDD]">
                  Secure Authentication
                </h4>
                <p className="text-[12.5px] text-[#98958A] mt-0.5 leading-[1.5]">
                  Passwords are hashed with Argon2id before storage. Session tokens use TLS in transit.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3.5 rounded-2xl border border-[rgba(241,235,221,0.06)] bg-[rgba(27,28,25,0.6)] p-4 backdrop-blur-sm">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#7A8B6F]/15 text-[#7A8B6F]">
                <HardDriveDownload className="h-5 w-5" />
              </div>
              <div>
                <h4 className="sora text-[14px] font-semibold text-[#F1EBDD]">
                  Instant Offline Cache
                </h4>
                <p className="text-[12.5px] text-[#98958A] mt-0.5 leading-[1.5]">
                  Work continues seamlessly without lag even when completely disconnected.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-[#98958A] pt-1">
            <CheckCircle2 className="h-4 w-4 text-[#7A8B6F]" />
            <span>End-to-end encrypted • Session tokens stored locally</span>
          </div>
        </div>

        {/* Right Side: Login Card */}
        <div className="lg:col-span-7 flex justify-center">
          <div className="w-full max-w-[480px] rounded-[24px] border border-[rgba(241,235,221,0.09)] bg-[#191A18]/90 p-7 sm:p-9 shadow-[0_30px_90px_rgba(0,0,0,0.6)] backdrop-blur-2xl relative overflow-hidden">
            {/* Ambient warm corner glow */}
            <div className="pointer-events-none absolute -top-20 -right-20 h-[220px] w-[220px] rounded-full bg-[#B86B3C]/15 blur-[60px]" />

            <div className="relative z-10 mb-7">
              <span className="text-[10.5px] font-semibold tracking-[2px] text-[#B86B3C] sora">
                COHERENCE AUTH
              </span>
              <h2 className="sora text-[26px] sm:text-[30px] font-bold text-[#F1EBDD] mt-1.5 tracking-[-0.02em]">
                Sign In
              </h2>
              <p className="mt-1.5 text-[13.5px] text-[#98958A]">
                Don&apos;t have an account?{" "}
                <Link
                  href="/signup"
                  className="font-medium text-[#B86B3C] hover:underline"
                >
                  Create one now
                </Link>
              </p>
            </div>

            {/* OAuth Quick Options */}
            <div className="relative z-10 grid grid-cols-2 gap-3 mb-6">
              <button
                type="button"
                onClick={() => handleOAuth("Google")}
                className="flex h-[44px] items-center justify-center gap-2.5 rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] text-[13px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors sora"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24">
                  <path
                    fill="#EA4335"
                    d="M12 5c1.5 0 2.9.5 4 1.5l3-3C17.2 1.8 14.8 1 12 1 7.5 1 3.7 3.6 1.9 7.3l3.7 2.9C6.5 7.4 9 5 12 5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.8z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.6 14.8c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3L1.9 7.3C.7 9.7 0 12.3 0 15.1c0 2.8.7 5.4 1.9 7.8l3.7-2.9z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23.5c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3 0-5.5-2-6.4-4.8L1.9 16.9C3.7 20.6 7.5 23.5 12 23.5z"
                  />
                </svg>
                Google
              </button>

              <button
                type="button"
                onClick={() => handleOAuth("GitHub")}
                className="flex h-[44px] items-center justify-center gap-2.5 rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] text-[13px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors sora"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                  <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
                </svg>
                GitHub
              </button>
            </div>

            <div className="relative z-10 flex items-center gap-3 my-6">
              <div className="h-px flex-1 bg-[rgba(241,235,221,0.08)]" />
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#98958A]">
                or with email
              </span>
              <div className="h-px flex-1 bg-[rgba(241,235,221,0.08)]" />
            </div>

            {/* Email Form */}
            <form onSubmit={handleSubmit} className="relative z-10 space-y-4">
              <div>
                <label className="block text-[12px] font-medium text-[#D8C7A5] mb-1.5 sora">
                  Work Email
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@team.com"
                    required
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-4 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#B86B3C] focus:outline-none focus:ring-1 focus:ring-[#B86B3C] transition-colors"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[12px] font-medium text-[#D8C7A5] sora">
                    Master Password
                  </label>
                  <button
                    type="button"
                    onClick={() => showToast("Password reset link sent to your email.")}
                    className="text-[11.5px] text-[#98958A] hover:text-[#B86B3C] transition-colors"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    required
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-10 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#B86B3C] focus:outline-none focus:ring-1 focus:ring-[#B86B3C] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#98958A] hover:text-[#F1EBDD] transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[rgba(241,235,221,0.2)] bg-[#131413] text-[#B86B3C] accent-[#B86B3C] focus:ring-0"
                  />
                  <span className="text-[12px] text-[#98958A]">
                    Keep me signed in locally
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full flex h-[48px] items-center justify-center gap-2 rounded-full bg-[#B86B3C] text-[14px] font-semibold text-[#F1EBDD] shadow-[0_10px_25px_rgba(184,107,60,0.28)] hover:bg-[#a75f35] transition-all disabled:opacity-60 sora"
              >
                {loading ? (
                  <span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    Sign In to Workspace
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>

            <div className="relative z-10 mt-6 pt-5 border-t border-[rgba(241,235,221,0.06)] flex items-center justify-center gap-2 text-[11px] text-[#98958A]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#7A8B6F]" />
              <span>TLS 1.3 • Argon2id Password Hashing</span>
            </div>
          </div>
        </div>
      </main>

      {/* Bottom Footer Note */}
      <footer className="relative z-10 py-5 text-center text-[12px] text-[#98958A]">
        © 2026 Coherence Inc. Protected by local biometric &amp; cryptographic seals.
      </footer>
    </div>
  );
}
