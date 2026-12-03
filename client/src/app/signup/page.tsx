"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { AuthConnection } from "@/components/common/AuthConnection";
import { warmServer, readinessMessage } from "@/lib/readiness";
import { authenticationFeedback } from "@/lib/authFeedback";
import { API_URL } from "@/lib/config";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { NoiseOverlay } from "@/components/common/NoiseOverlay";
import {
  User,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Sparkles,
  ArrowLeft,
  Users,
} from "lucide-react";

export default function SignupPage() {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const [feedback, setFeedback] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});


  const router = useRouter();
  const { user, ready, validated, signup } = useAuth();

  useEffect(() => {
    if (ready && user && validated) router.replace("/app");
  }, [ready, user, validated, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const next: Record<string, string> = {};
    if (!fullName.trim()) next.name = "Enter your name.";
    if (!email.trim()) next.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = "Enter a valid email address.";
    if (password.length < 8) next.password = "Use at least 8 characters.";
    if (!agreed) next.terms = "Confirm that you have read the terms and privacy information.";
    setErrors(next); setFeedback("");
    if (Object.keys(next).length) {
      setFeedback("Check the highlighted fields.");
      document.getElementById("signup-" + Object.keys(next)[0])?.focus();
      return;
    }
    submitting.current = true; setLoading(true);
    try {
      const connection = await warmServer({ force: true });
      if (connection.state !== "ready") { setFeedback(readinessMessage(connection.state)); return; }
      await signup({ name: fullName.trim(), email: email.trim(), password, workspaceName });
      router.replace("/app");
    } catch (error) { setFeedback(authenticationFeedback(error)); }
    finally { submitting.current = false; setLoading(false); }
  };

  return (
    <div className="auth-page relative min-h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col justify-between selection:bg-[#B86B3C]/30">
      <NoiseOverlay />

      {/* Top Header */}
      <header className="relative z-20 flex items-center justify-between px-6 py-6 max-w-[1360px] mx-auto w-full">
        <Link href="/" aria-label="Coherence home" className="inline-block transition-transform hover:opacity-90">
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
      <main className="relative z-10 mx-auto max-w-[1240px] w-full px-4 sm:px-6 py-6 sm:py-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center flex-1">
        {/* Left Side: Pitch and What You Get */}
        <div className="hidden lg:flex lg:col-span-5 flex-col justify-center space-y-8 pr-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-[rgba(241,235,221,0.08)] bg-[#1B1C19]/80 px-3.5 py-1.5 backdrop-blur-md w-fit">
            <span className="h-2 w-2 rounded-full bg-[#B86B3C] animate-pulse" />
            <span className="text-[11px] font-semibold tracking-wider text-[#D8C7A5] sora">
              CREATE YOUR WORKSPACE
            </span>
          </div>

          <div>
            <p className="sora text-[38px] xl:text-[44px] font-bold text-[#F1EBDD] leading-[1.05] tracking-[-0.03em]">
              Start your shared workspace.
            </p>
            <p className="mt-4 text-[15px] leading-[1.65] text-[#98958A]">
              Create an account to share documents and retain account-specific drafts on this browser. Storage and synchronization have limits.
            </p>
          </div>

          <div className="space-y-3.5 pt-1">
            <div className="flex items-center gap-3 text-[14px] text-[#D8C7A5]">
              <div className="grid h-6 w-6 place-items-center rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F]">
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <span>Documents, notes, code, spreadsheets and slides</span>
            </div>
            <div className="flex items-center gap-3 text-[14px] text-[#D8C7A5]">
              <div className="grid h-6 w-6 place-items-center rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F]">
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <span>Role-based access control for collaborators</span>
            </div>
            <div className="flex items-center gap-3 text-[14px] text-[#D8C7A5]">
              <div className="grid h-6 w-6 place-items-center rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F]">
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <span>Version history with manual snapshots</span>
            </div>
            <div className="flex items-center gap-3 text-[14px] text-[#D8C7A5]">
              <div className="grid h-6 w-6 place-items-center rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F]">
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <span>Export formats vary by editor</span>
            </div>
          </div>

          <div className="rounded-2xl border border-[rgba(241,235,221,0.08)] bg-[rgba(27,28,25,0.7)] p-4 backdrop-blur-sm flex items-center gap-4">
            <div className="h-10 w-10 rounded-full bg-[#B86B3C]/20 border border-[#B86B3C]/40 grid place-items-center text-[#D99B6C]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-[#F1EBDD] sora">
                Independent Web Project
              </div>
              <div className="text-[12px] text-[#98958A]">
                Local drafts and server-acknowledged synchronization.
              </div>
            </div>
          </div>
        </div>

        {/* Right Side: Registration Card */}
        <div className="lg:col-span-7 flex justify-center">
          <div className="w-full max-w-[500px] rounded-[24px] border border-[rgba(241,235,221,0.09)] bg-[#191A18]/90 p-5 sm:p-9 shadow-[0_30px_90px_rgba(0,0,0,0.6)] backdrop-blur-2xl relative overflow-hidden">
            {/* Ambient warm corner glow */}
            <div className="pointer-events-none absolute -top-20 -right-20 h-[220px] w-[220px] rounded-full bg-[#7A8B6F]/15 blur-[60px]" />

            <div className="relative z-10 mb-6">
              <span className="text-[10.5px] font-semibold tracking-[2px] text-[#7A8B6F] sora">
                CREATE ACCOUNT
              </span>
              <h1 className="sora text-[26px] sm:text-[30px] font-bold text-[#F1EBDD] mt-1.5 tracking-[-0.02em]">Get Started with Coherence</h1>
              <p className="mt-1.5 text-[13.5px] text-[#98958A]">
                Already have an account?{" "}
                <Link
                  href="/login"
                  className="font-medium text-[#D99B6C] hover:underline"
                >
                  Log in instead
                </Link>
              </p>
            </div>

            <AuthConnection />
            {/* OAuth Quick Options */}
            <div className="relative z-10 grid grid-cols-2 gap-3 mb-5">
              <a
                href={`${API_URL}/api/auth/google`}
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
              </a>

              <a
                href={`${API_URL}/api/auth/github`}
                className="flex h-[44px] items-center justify-center gap-2.5 rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] text-[13px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors sora"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                  <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
                </svg>
                GitHub
              </a>
            </div>

            <div className="relative z-10 flex items-center gap-3 my-5">
              <div className="h-px flex-1 bg-[rgba(241,235,221,0.08)]" />
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#98958A]">
                or sign up with email
              </span>
              <div className="h-px flex-1 bg-[rgba(241,235,221,0.08)]" />
            </div>

            {/* Signup Form */}
            <p role="alert" aria-atomic="true" className="relative z-10 mb-3 text-[14px] leading-relaxed text-[#F3C6AA]">{feedback}</p>
            <p role="status" aria-live="polite" className="sr-only">{loading ? "Creating account…" : ""}</p>
            <form noValidate aria-busy={loading} onSubmit={handleSubmit} className="relative z-10 space-y-3.5">
              <div>
                <label htmlFor="signup-name" className="block text-[12px] font-medium text-[#D8C7A5] mb-1 sora">Full Name (required)</label>
                <div className="relative">
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type="text"
                    id="signup-name" name="name" autoComplete="name"
                    aria-invalid={!!errors.name} aria-describedby={errors.name ? "signup-name-error" : undefined}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ada Lovelace"
                    required
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-4 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#7A8B6F] focus:outline-none focus:ring-1 focus:ring-[#7A8B6F] transition-colors"
                  />
                </div>
                  {errors.name && <p id="signup-name-error" className="mt-2 text-[13px] text-[#F3C6AA]">{errors.name}</p>}
              </div>

              <div>
                <label htmlFor="signup-email" className="block text-[12px] font-medium text-[#D8C7A5] mb-1 sora">Work Email (required)</label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type="email"
                    id="signup-email" name="email" autoComplete="email"
                    aria-invalid={!!errors.email} aria-describedby={errors.email ? "signup-email-error" : undefined}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ada@company.com"
                    required
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-4 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#7A8B6F] focus:outline-none focus:ring-1 focus:ring-[#7A8B6F] transition-colors"
                  />
                </div>
                  {errors.email && <p id="signup-email-error" className="mt-2 text-[13px] text-[#F3C6AA]">{errors.email}</p>}
              </div>

              <div>
                <label htmlFor="signup-workspace" className="block text-[12px] font-medium text-[#D8C7A5] mb-1 sora">Workspace Name (Optional)</label>
                <div className="relative">
                  <Users className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type="text"
                    id="signup-workspace" name="workspaceName" autoComplete="off"
                    aria-invalid={!!errors.workspace} aria-describedby={errors.workspace ? "signup-workspace-error" : undefined}
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    placeholder="Acme Studio"
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-4 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#7A8B6F] focus:outline-none focus:ring-1 focus:ring-[#7A8B6F] transition-colors"
                  />
                </div>
                  {errors.workspace && <p id="signup-workspace-error" className="mt-2 text-[13px] text-[#F3C6AA]">{errors.workspace}</p>}
              </div>

              <div>
                <label htmlFor="signup-password" className="block text-[12px] font-medium text-[#D8C7A5] mb-1 sora">Password (required)</label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#98958A]" />
                  <input
                    type={showPassword ? "text" : "password"}
                    id="signup-password" name="password" autoComplete="new-password"
                    aria-invalid={!!errors.password} aria-describedby={errors.password ? "signup-password-error" : undefined}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    required
                    minLength={8}
                    className="w-full rounded-xl border border-[rgba(241,235,221,0.08)] bg-[#131413] pl-10 pr-10 py-2.5 text-[13.5px] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#7A8B6F] focus:outline-none focus:ring-1 focus:ring-[#7A8B6F] transition-colors"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} aria-controls="signup-password"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-1 top-1/2 -translate-y-1/2 grid h-11 w-11 place-items-center text-[#98958A] hover:text-[#F1EBDD] transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                  {errors.password && <p id="signup-password-error" className="mt-2 text-[13px] text-[#F3C6AA]">{errors.password}</p>}
              </div>

              <div className="pt-1">
                {errors.terms && <p id="signup-terms-error" className="mb-2 text-[13px] text-[#F3C6AA]">{errors.terms}</p>}
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input
                    id="signup-terms" name="terms" aria-invalid={!!errors.terms} aria-describedby={errors.terms ? "signup-terms-error" : undefined}
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    required
                    className="mt-0.5 h-3.5 w-3.5 rounded border-[rgba(241,235,221,0.2)] bg-[#131413] text-[#D99B6C] accent-[#B86B3C] focus:ring-0"
                  />
                  <span className="text-[12px] text-[#98958A] leading-[1.4]">
                    I have read the{" "}
                    <Link
                      href="/terms-of-service"
                      className="text-[#D8C7A5] hover:underline"
                    >
                      Terms of Service
                    </Link>{" "}
                    and{" "}
                    <Link
                      href="/privacy-policy"
                      className="text-[#D8C7A5] hover:underline"
                    >
                      Privacy Policy
                    </Link>
                    . Operator contact information and legal review are pending.
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 w-full flex h-[48px] items-center justify-center gap-2 rounded-full bg-[#B86B3C] text-[14px] font-semibold text-[#F1EBDD] shadow-[0_10px_25px_rgba(184,107,60,0.28)] hover:bg-[#a75f35] transition-all disabled:opacity-60 sora"
              >
                {loading ? (
                  <><span aria-hidden="true" className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Creating account…</>
                ) : (
                  <>
                    Create Workspace
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>

            <div className="relative z-10 mt-5 pt-4 border-t border-[rgba(241,235,221,0.06)] flex items-center justify-center gap-2 text-[11px] text-[#98958A]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#7A8B6F]" />
              <span>Local drafts are not encrypted • Access is server-authorized</span>
            </div>
          </div>
        </div>
      </main>

      {/* Bottom Footer Note */}
      <footer className="relative z-10 py-4 text-center text-[12px] text-[#98958A]">
        Coherence · Independent software project
      </footer>
    </div>
  );
}
