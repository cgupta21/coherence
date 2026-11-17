"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { wipeLocalData } from "@/lib/offlineStore";
import {
  LogOut,
  Laptop,
  Moon,
  Sun,
  Download,
  Trash2,
  CheckCircle2,
  ArrowLeft,
  Save
} from "lucide-react";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { Toast } from "@/components/common/Toast";
import { useAppDialog } from "@/components/common/AppDialog";
import { useTheme
} from "@/context/ThemeContext";

export default function ProfilePage() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const { confirmDialog, promptDialog, dialog } = useAppDialog(resolvedTheme === "light");

  // Profile Form State
  const router = useRouter();
  const { user, ready, logout, updateProfile } = useAuth();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [bio, setBio] = useState("");
  const [organization, setOrganization] = useState("");
  const [location, setLocation] = useState("");

  useEffect(() => {
    if (ready && !user) router.replace("/login");
  }, [ready, user, router]);

  useEffect(() => {
    if (!user) return;
    setFullName(user.name);
    setEmail(user.email);
    setBio(user.bio);
    setOrganization(user.organization);
    setLocation(user.location);
  }, [user]);


  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateProfile({ name: fullName, bio, organization, location });
      showToast("Profile updated successfully!");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not save your profile.");
    }
  };

  if (!user) return null;

  const isLight = resolvedTheme === "light";

  return (
    <div
      className={`min-h-screen w-full transition-colors duration-200 select-none ${
        isLight
          ? "bg-[#F7F5F0] text-[#1E1F1D]"
          : "bg-[#101110] text-[#F1EBDD]"
      }`}
    >
      <Toast message={toastMessage} />
      {dialog}

      {/* Top Header */}
      <header
        className={`sticky top-0 z-30 border-b px-6 py-4 flex items-center justify-between backdrop-blur-xl ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#F7F5F0]/90"
            : "border-[rgba(241,235,221,0.06)] bg-[#101110]/90"
        }`}
      >
        <div className="flex items-center gap-4">
          <Link
            href="/app"
            className={`flex items-center gap-1.5 text-[13px] font-medium transition-colors ${
              isLight
                ? "text-[#6B685F] hover:text-[#1E1F1D]"
                : "text-[#98958A] hover:text-[#F1EBDD]"
            }`}
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Workspace</span>
          </Link>
          <span className="text-[14px] opacity-30">/</span>
          <h1 className="sora text-[15px] font-bold">Profile &amp; Settings</h1>
        </div>

        <div className="flex items-center gap-4">
          <button
            onClick={() => {
              logout();
              router.replace("/");
            }}
            className={`flex items-center gap-1.5 text-[13px] font-medium transition-colors ${
              isLight ? "text-[#6B685F] hover:text-[#1E1F1D]" : "text-[#98958A] hover:text-[#F1EBDD]"
            }`}
          >
            <LogOut className="h-4 w-4" />
            <span>Sign out</span>
          </button>
          <Link href="/" className="hover:opacity-90">
            <CoherenceLogo size="sm" />
          </Link>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-[960px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-10">
        {/* Profile Card Header */}
        <div
          className={`rounded-2xl border p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 shadow-sm ${
            isLight
              ? "border-[rgba(0,0,0,0.08)] bg-white"
              : "border-[rgba(241,235,221,0.08)] bg-[#161715]"
          }`}
        >
          <div className="flex items-center gap-5">
            {user.avatar ? (
              <Image
                src={user.avatar}
                alt={fullName}
                width={64}
                height={64}
                unoptimized
                className="h-16 w-16 rounded-full object-cover shadow-md ring-2 ring-[#B86B3C]/30"
              />
            ) : (
              <div className="h-16 w-16 rounded-full bg-[#B86B3C] grid place-items-center text-white text-[24px] font-bold sora shadow-md">
                {fullName.trim()[0]?.toUpperCase() ?? "?"}
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <h2 className="sora text-[20px] font-bold">{fullName}</h2>
                <span className="px-2 py-0.5 rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F] text-[11px] font-semibold">
                  {user.provider && user.provider !== "local"
                    ? `${user.provider[0].toUpperCase()}${user.provider.slice(1)} account`
                    : "Pro Plan"}
                </span>
              </div>
              <p
                className={`text-[13px] mt-0.5 ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                {email} • {organization}
              </p>
            </div>
          </div>

          <button
            onClick={async () => {
              const url = await promptDialog({ title: "Change avatar", description: "Paste an image URL, or leave it blank to remove your avatar.", inputLabel: "Image URL", inputType: "url", allowEmpty: true, maxLength: 2000, confirmLabel: "Save avatar" });
              if (url === null) return;
              try {
                await updateProfile({ avatar: url.trim() || null });
                showToast(url.trim() ? "Avatar updated" : "Avatar removed");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Could not update your avatar.");
              }
            }}
            className="px-4 py-2 rounded-xl bg-[#B86B3C] text-white text-[13px] font-semibold hover:bg-[#a75f35] transition-colors sora shadow-sm"
          >
            Change Avatar
          </button>
        </div>

        {/* Section 1: Appearance & Theming (Light, Dark, Device) */}
        <section
          className={`rounded-2xl border p-6 sm:p-8 space-y-6 shadow-sm ${
            isLight
              ? "border-[rgba(0,0,0,0.08)] bg-white"
              : "border-[rgba(241,235,221,0.08)] bg-[#161715]"
          }`}
        >
          <div>
            <span className="text-[11px] font-semibold tracking-wider text-[#B86B3C] uppercase sora">
              Appearance &amp; Display
            </span>
            <h3 className="sora text-[18px] font-bold mt-1">Interface Theme</h3>
            <p
              className={`text-[13px] mt-1 ${
                isLight ? "text-[#6B685F]" : "text-[#98958A]"
              }`}
            >
              Choose how Coherence looks to you. This changes the app workspace and profile without impacting the public landing page.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            {/* Light Mode */}
            <button
              onClick={() => {
                setTheme("light");
                showToast("Switched to Light Mode");
              }}
              className={`relative rounded-xl border p-4 text-left transition-all ${
                theme === "light"
                  ? "border-[#B86B3C] ring-2 ring-[#B86B3C]/30 bg-[#B86B3C]/5"
                  : isLight
                  ? "border-[rgba(0,0,0,0.1)] hover:border-[rgba(0,0,0,0.2)] bg-[#FAF8F5]"
                  : "border-[rgba(241,235,221,0.08)] hover:border-[rgba(241,235,221,0.18)] bg-[#1B1C19]"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="h-9 w-9 rounded-lg bg-amber-500/15 grid place-items-center text-amber-600">
                  <Sun className="h-5 w-5" />
                </div>
                {theme === "light" && (
                  <CheckCircle2 className="h-4 w-4 text-[#B86B3C]" />
                )}
              </div>
              <h4 className="sora text-[14px] font-semibold">Light Theme</h4>
              <p
                className={`text-[12px] mt-1 leading-[1.4] ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                Warm alabaster tones designed for high-clarity daylight environments.
              </p>
            </button>

            {/* Dark Mode */}
            <button
              onClick={() => {
                setTheme("dark");
                showToast("Switched to Dark Mode");
              }}
              className={`relative rounded-xl border p-4 text-left transition-all ${
                theme === "dark"
                  ? "border-[#B86B3C] ring-2 ring-[#B86B3C]/30 bg-[#B86B3C]/5"
                  : isLight
                  ? "border-[rgba(0,0,0,0.1)] hover:border-[rgba(0,0,0,0.2)] bg-[#FAF8F5]"
                  : "border-[rgba(241,235,221,0.08)] hover:border-[rgba(241,235,221,0.18)] bg-[#1B1C19]"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="h-9 w-9 rounded-lg bg-stone-500/15 grid place-items-center text-stone-300">
                  <Moon className="h-5 w-5" />
                </div>
                {theme === "dark" && (
                  <CheckCircle2 className="h-4 w-4 text-[#B86B3C]" />
                )}
              </div>
              <h4 className="sora text-[14px] font-semibold">Dark Theme</h4>
              <p
                className={`text-[12px] mt-1 leading-[1.4] ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                Obsidian and mineral dark canvas optimized for eye relief and focus.
              </p>
            </button>

            {/* Device / System Preference */}
            <button
              onClick={() => {
                setTheme("system");
                showToast("Synced with Device System Preference");
              }}
              className={`relative rounded-xl border p-4 text-left transition-all ${
                theme === "system"
                  ? "border-[#B86B3C] ring-2 ring-[#B86B3C]/30 bg-[#B86B3C]/5"
                  : isLight
                  ? "border-[rgba(0,0,0,0.1)] hover:border-[rgba(0,0,0,0.2)] bg-[#FAF8F5]"
                  : "border-[rgba(241,235,221,0.08)] hover:border-[rgba(241,235,221,0.18)] bg-[#1B1C19]"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="h-9 w-9 rounded-lg bg-blue-500/15 grid place-items-center text-blue-400">
                  <Laptop className="h-5 w-5" />
                </div>
                {theme === "system" && (
                  <CheckCircle2 className="h-4 w-4 text-[#B86B3C]" />
                )}
              </div>
              <h4 className="sora text-[14px] font-semibold">Device Default</h4>
              <p
                className={`text-[12px] mt-1 leading-[1.4] ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                Automatically adapt based on your operating system&apos;s active theme.
              </p>
            </button>
          </div>
        </section>

        {/* Section 2: Account Information Form */}
        <form
          onSubmit={handleSaveProfile}
          className={`rounded-2xl border p-6 sm:p-8 space-y-6 shadow-sm ${
            isLight
              ? "border-[rgba(0,0,0,0.08)] bg-white"
              : "border-[rgba(241,235,221,0.08)] bg-[#161715]"
          }`}
        >
          <div>
            <span className="text-[11px] font-semibold tracking-wider text-[#7A8B6F] uppercase sora">
              Personal Details
            </span>
            <h3 className="sora text-[18px] font-bold mt-1">Profile &amp; Identity</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label className="block text-[12px] font-medium mb-1.5 sora">
                Display Name
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-[13.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
                  isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD]"
                }`}
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium mb-1.5 sora">
                Primary Email
              </label>
              <input
                type="email"
                value={email}
                readOnly
                title="Email cannot be changed"
                onChange={(e) => setEmail(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-[13.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
                  isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD]"
                }`}
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium mb-1.5 sora">
                Organization / Team
              </label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-[13.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
                  isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD]"
                }`}
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium mb-1.5 sora">
                Location
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-[13.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
                  isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD]"
                }`}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[12px] font-medium mb-1.5 sora">
                Bio / Status
              </label>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={3}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-[13.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
                  isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD]"
                }`}
              />
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#B86B3C] text-white text-[13.5px] font-semibold hover:bg-[#a75f35] transition-all sora shadow-md"
            >
              <Save className="h-4 w-4" />
              Save Changes
            </button>
          </div>
        </form>

        {/* Section 3: Sovereign Vault & Storage Settings */}
        <section
          className={`rounded-2xl border p-6 sm:p-8 space-y-5 shadow-sm ${
            isLight
              ? "border-[rgba(0,0,0,0.08)] bg-white"
              : "border-[rgba(241,235,221,0.08)] bg-[#161715]"
          }`}
        >
          <div>
            <span className="text-[11px] font-semibold tracking-wider text-[#D8C7A5] uppercase sora">
              Storage &amp; Encryption
            </span>
            <h3 className="sora text-[18px] font-bold mt-1">Local Database &amp; Sync</h3>
          </div>

          <div className="space-y-1.5">
            <div className="text-[13.5px] font-semibold sora">Offline-first by default</div>
            <div className={`text-[12.5px] leading-relaxed ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}>
              Every edit is saved on this device first (IndexedDB) and synced automatically whenever you are online.
              Local copies are not encrypted — use “Purge local vault” below on a shared computer.
            </div>
          </div>
        </section>

        {/* Section 4: Data Export & Danger Zone */}
        <section
          className={`rounded-2xl border p-6 sm:p-8 space-y-4 shadow-sm ${
            isLight
              ? "border-red-200 bg-red-50/30"
              : "border-red-900/30 bg-red-950/10"
          }`}
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="sora text-[16px] font-bold text-red-500">
                Data Management
              </h3>
              <p
                className={`text-[12.5px] mt-0.5 ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                Export complete workspace archive or purge local cache.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => showToast("Open a document and use Export to get TXT, Markdown, DOCX or PDF")}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[rgba(0,0,0,0.1)] dark:border-[rgba(241,235,221,0.1)] text-[12.5px] font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Export Archive
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (
                    await confirmDialog({ title: "Clear offline data?", description: "Remove all offline copies from this device? Edits that have not synced yet will be lost.", confirmLabel: "Clear offline data", danger: true })
                  ) {
                    wipeLocalData(true);
                    showToast("Local caches cleared");
                  }
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 hover:bg-red-600/25 text-[12.5px] font-medium transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Purge Local Vault
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
