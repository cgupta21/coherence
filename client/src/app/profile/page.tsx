"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Camera, Check, CheckCircle2, HardDrive, Laptop, Loader2, LogOut, Moon, Palette, Save, Sun, Trash2, UserRound } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { accountStoragePaused, wipeLocalData } from "@/lib/offlineStore";
import { hasQuarantinedDrafts } from "@/lib/offlineDrafts";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { Toast } from "@/components/common/Toast";
import { useAppDialog } from "@/components/common/AppDialog";
import { AvatarPicker } from "@/components/profile/AvatarPicker";
import { DeleteAccountDialog } from "@/components/profile/DeleteAccountDialog";
import { UserAvatar } from "@/components/common/UserAvatar";

const themes = [
  { value: "light", label: "Light", description: "A little more daylight.", icon: Sun },
  { value: "dark", label: "Dark", description: "Less glare, more focus.", icon: Moon },
  { value: "system", label: "Device", description: "Follow your device.", icon: Laptop },
] as const;

export default function ProfilePage() {
  const { user } = useAuth();
  return <AccountProfile key={user?.id ?? "anonymous"} />;
}

function AccountProfile() {
  const router = useRouter();
  const { user, ready, validated, sessionState, logout, updateProfile } = useAuth();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const isLight = resolvedTheme === "light";
  const { confirmDialog, dialog } = useAppDialog(isLight);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [fullName, setFullName] = useState("");
  const [bio, setBio] = useState("");
  const [organization, setOrganization] = useState("");
  const [location, setLocation] = useState("");
  const [saving, setSaving] = useState(false);
  const saveFlight = useRef(false);
  const [saveError, setSaveError] = useState("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cleanupStatus, setCleanupStatus] = useState("");
  const [legacyDrafts, setLegacyDrafts] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  useEffect(() => { if (ready && !user) router.replace("/login"); }, [ready, user, router]);
  useEffect(() => {
    let active = true;
    void hasQuarantinedDrafts().then((found) => { if (active) setLegacyDrafts(found); }).catch(() => {});
    return () => { active = false; };
  }, []);
  // Avatar updates preserve unfinished profile edits.
  const savedName = user?.name;
  const savedBio = user?.bio;
  const savedOrganization = user?.organization;
  const savedLocation = user?.location;
  useEffect(() => {
    if (savedName === undefined) return;
    setFullName(savedName); setBio(savedBio ?? ""); setOrganization(savedOrganization ?? ""); setLocation(savedLocation ?? "");
  }, [savedName, savedBio, savedOrganization, savedLocation]);
  const showToast = (message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMessage(message);
    toastTimer.current = setTimeout(() => setToastMessage(null), 3000);
  };
  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saveFlight.current || !validated) return;
    if (!fullName.trim()) { setSaveError("Enter your name."); document.getElementById("profile-name")?.focus(); return; }
    saveFlight.current = true;
    setSaving(true); setSaveError("");
    try { await updateProfile({ name: fullName, bio, organization, location }); showToast("Profile updated successfully!"); }
    catch (error) { setSaveError(error instanceof Error ? error.message : "Could not save your profile. Try again."); }
    finally { saveFlight.current = false; setSaving(false); }
  };
  const clearLocalData = async () => {
    if (!user || clearing) return;
    if (!await confirmDialog({ title: "Clear offline data?", description: "Remove this account’s drafts, pending documents, and cached workspace data from this browser? Unsynced work will be lost. Server documents and other accounts’ drafts are kept.", confirmLabel: "Clear offline data", danger: true })) return;
    setClearing(true);
    setCleanupStatus("Clearing offline data…");
    const result = await wipeLocalData(user.id);
    setClearing(false);
    setCleanupStatus(result === "cleared"
      ? "Offline data cleared for this account."
      : "Cleanup is incomplete. Close other Coherence tabs and retry if cleanup is still pending.");
  };
  if (!user) return <main className={`min-h-dvh p-6 ${isLight ? "bg-[#F7F5F0] text-[#1E1F1D]" : "bg-[#101110] text-[#F1EBDD]"}`} aria-busy={!ready}><p role="status">{ready ? "Opening sign-in…" : "Loading profile…"}</p></main>;
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  const line = isLight ? "border-black/10" : "border-white/10";
  const card = `rounded-2xl border ${line} ${isLight ? "bg-white" : "bg-[#171816]"}`;
  const field = `w-full min-w-0 rounded-xl border px-3.5 py-3 text-[16px] sm:text-[14px] outline-none focus:border-[#B86B3C] focus:ring-2 focus:ring-[#B86B3C]/15 ${line} ${isLight ? "bg-[#FAF8F5]" : "bg-[#101110]"}`;
  const primary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#98532F] px-5 text-[13px] font-semibold text-white hover:bg-[#a75f35] disabled:opacity-50 disabled:cursor-not-allowed transition-colors";
  const hasChanges = fullName !== user.name || bio !== user.bio || organization !== user.organization || location !== user.location;
  return <div className={`profile-page min-h-dvh w-full ${isLight ? "bg-[#F7F5F0] text-[#1E1F1D]" : "bg-[#101110] text-[#F1EBDD]"}`}>
    <Toast message={toastMessage} />{dialog}
    {deleting && <DeleteAccountDialog isLight={isLight} onClose={() => setDeleting(false)} />}
    {avatarPickerOpen && <AvatarPicker avatar={user.avatar} name={user.name} isLight={isLight} onClose={() => setAvatarPickerOpen(false)} onSaved={() => showToast("Avatar updated")} />}
    <header className={`border-b ${line}`}>
      <div className="mx-auto flex min-h-18 max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-8">
        <Link href="/" aria-label="Coherence home" className="shrink-0"><CoherenceLogo size="sm" /></Link>
        <Link href="/app" className={`inline-flex min-h-11 items-center gap-2 rounded-xl px-2 sm:px-3 text-[12px] sm:text-[13px] font-medium hover:bg-[#B86B3C]/10 ${muted}`}><ArrowLeft className="h-4 w-4 shrink-0" /><span>Back to Workspace</span></Link>
      </div>
    </header>
    <main className="mx-auto w-full max-w-[1200px] px-4 py-7 sm:px-8 sm:py-10 lg:py-12">
      <div className="mb-7 sm:mb-9"><p className="sora mb-2 text-[11px] font-semibold tracking-[0.16em] uppercase text-[#B86B3C]">Your space, your way</p><h1 className="sora text-[28px] sm:text-[36px] font-semibold tracking-tight leading-tight">Profile &amp; Settings</h1><p className={`mt-3 max-w-[520px] text-[14px] leading-relaxed ${muted}`}>A few personal touches. A workspace that feels like you.</p></div>
      {!validated && <p role="status" className={`mb-6 rounded-xl border border-[#B86B3C]/25 bg-[#B86B3C]/10 p-4 text-[13px] ${muted}`}>{sessionState === "expired" ? "Your session expired. Sign in again to update your profile or avatar." : "You’re offline. Connect to update your profile or avatar. Your theme still works on this device."}{sessionState === "expired" && <Link href="/login?expired=1" className="ml-2 inline-flex min-h-11 items-center underline">Sign in again</Link>}</p>}
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-8">
        <aside className="min-w-0 lg:sticky lg:top-6"><div className={`${card} p-5 sm:p-6`}>
          <div className="flex items-center gap-4 lg:flex-col lg:items-start">
            <button type="button" aria-label="Change Avatar" onClick={() => setAvatarPickerOpen(true)} className="relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#B86B3C]"><UserAvatar avatar={user.avatar} name={user.name} size={72} className="ring-4 ring-[#B86B3C]/10" /><span className={`absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full border ${line} ${isLight ? "bg-white" : "bg-[#242520]"}`}><Camera className="h-3.5 w-3.5" /></span></button>
            <div className="min-w-0"><h2 className="sora break-words text-[18px] font-semibold leading-snug">{user.name}</h2><p className={`mt-1 break-all text-[12px] leading-relaxed ${muted}`}>{user.email}</p><button onClick={() => setAvatarPickerOpen(true)} className="min-h-10 text-[12px] font-semibold text-[#B86B3C] hover:underline">Change picture</button></div>
          </div>
          <nav aria-label="Settings sections" className={`mt-5 grid grid-cols-3 gap-1 border-t pt-4 lg:flex lg:flex-col ${line}`}>{[{ id: "profile-details", label: "Personal details", short: "Details", icon: UserRound }, { id: "appearance", label: "Appearance", short: "Theme", icon: Palette }, { id: "device-data", label: "Device & data", short: "Device", icon: HardDrive }].map(({ id, label, short, icon: Icon }) => <a key={id} href={`#${id}`} aria-label={label} className={`flex min-h-11 flex-col sm:flex-row items-center justify-center lg:justify-start gap-2 rounded-lg px-2 lg:px-3 text-[12px] font-medium hover:bg-[#B86B3C]/10 ${muted}`}><Icon className="h-4 w-4 text-[#B86B3C]" /><span className="sm:hidden">{short}</span><span className="hidden sm:inline">{label}</span></a>)}</nav>
          <button onClick={() => { logout(); router.replace("/"); }} className={`mt-4 flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-[12px] font-medium hover:bg-red-500/10 ${muted}`}><LogOut className="h-4 w-4" />Sign out</button>
        </div><p className={`mt-4 hidden px-2 text-[11px] leading-relaxed lg:block ${muted}`}>Made for your ideas, wherever you work.</p></aside>
        <div className="min-w-0 space-y-6">
          <form noValidate id="profile-details" onSubmit={saveProfile} aria-busy={saving} className={`${card} scroll-mt-6 p-5 sm:p-7`}>
            <div className="mb-6 flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#B86B3C]/10 text-[#B86B3C]"><UserRound className="h-5 w-5" /></span><div><h2 className="sora text-[18px] font-semibold">Personal details</h2><p className={`mt-1 text-[12px] leading-relaxed ${muted}`}>How you show up in your workspace.</p></div></div>
            <div className="grid min-w-0 grid-cols-1 gap-5 sm:grid-cols-2">
              <div className="min-w-0"><label htmlFor="profile-name" className="mb-2 block text-[12px] font-medium">Display name (required)</label><input id="profile-name" aria-invalid={!!saveError && !fullName.trim()} aria-describedby={saveError ? "profile-save-error" : undefined} autoComplete="name" required maxLength={80} value={fullName} onChange={(e) => setFullName(e.target.value)} className={field} /></div>
              <div className="min-w-0"><label htmlFor="profile-email" className="mb-2 block text-[12px] font-medium">Email address</label><input id="profile-email" type="email" autoComplete="email" readOnly value={user.email} title="Email cannot be changed" className={`${field} ${muted}`} /><p className={`mt-1.5 text-[11px] ${muted}`}>Linked to your sign-in account.</p></div>
              <div className="min-w-0"><label htmlFor="profile-team" className="mb-2 block text-[12px] font-medium">Organization / Team</label><input id="profile-team" autoComplete="organization" maxLength={80} placeholder="Where you work or build" value={organization} onChange={(e) => setOrganization(e.target.value)} className={field} /></div>
              <div className="min-w-0"><label htmlFor="profile-location" className="mb-2 block text-[12px] font-medium">Location</label><input id="profile-location" maxLength={80} placeholder="City, country, or somewhere online" value={location} onChange={(e) => setLocation(e.target.value)} className={field} /></div>
              <div className="min-w-0 sm:col-span-2"><label htmlFor="profile-bio" className="mb-2 block text-[12px] font-medium">Bio / Status</label><textarea id="profile-bio" rows={3} maxLength={300} placeholder="What are you working on?" value={bio} onChange={(e) => setBio(e.target.value)} className={`${field} resize-y`} /><p className={`mt-1 text-right text-[11px] ${muted}`}>{bio.length}/300</p></div>
            </div>
            {saveError && <p id="profile-save-error" role="alert" className={`mt-4 text-[13px] ${isLight ? "text-[#A32626]" : "text-[#FFA5A5]"}`}>{saveError}</p>}
            <div className={`mt-5 flex flex-col gap-3 border-t pt-5 sm:flex-row sm:items-center sm:justify-between ${line}`}><p role="status" className={`flex items-center gap-2 text-[11px] ${muted}`}>{hasChanges ? "You have unsaved changes." : <><CheckCircle2 className="h-3.5 w-3.5 text-[#7A8B6F]" />Your details are up to date.</>}</p><button type="submit" disabled={saving || !validated || !hasChanges} className={primary}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}{saving ? "Saving…" : "Save Changes"}</button></div>
          </form>
          <section id="appearance" className={`${card} scroll-mt-6 p-5 sm:p-7`} aria-labelledby="appearance-heading">
            <div className="mb-6 flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#7A8B6F]/15 text-[#7A8B6F]"><Palette className="h-5 w-5" /></span><div><h2 id="appearance-heading" className="sora text-[18px] font-semibold">Appearance</h2><p className={`mt-1 text-[12px] leading-relaxed ${muted}`}>Choose a theme that’s comfortable for you.</p></div></div>
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-3">{themes.map(({ value, label, description, icon: Icon }) => <button key={value} type="button" aria-label={`${label} theme`} aria-pressed={theme === value} onClick={() => { setTheme(value); showToast(`Theme set to ${label.toLowerCase()}`); }} className={`min-w-0 rounded-xl border p-3 text-left transition-colors ${theme === value ? "border-[#B86B3C] bg-[#B86B3C]/5 ring-1 ring-[#B86B3C]" : `${line} hover:border-[#B86B3C]/50`}`}>
              <div aria-hidden="true" className={`mb-3 flex h-[65px] overflow-hidden rounded-lg border border-black/10 ${value === "dark" ? "bg-[#20221e]" : value === "light" ? "bg-[#F3F0E8]" : "bg-[linear-gradient(90deg,#F3F0E8_50%,#20221e_50%)]"}`}><div className="w-1/4 border-r border-[#B86B3C]/15 bg-[#B86B3C]/10" /><div className="flex-1 space-y-2 p-3"><div className="h-1.5 w-2/3 rounded-full bg-[#B86B3C]/70" /><div className={`h-1.5 w-full rounded-full ${value === "dark" ? "bg-white/15" : "bg-[#98958A]/25"}`} /><div className="h-1.5 w-3/4 rounded-full bg-[#98958A]/20" /></div></div>
              <span className="flex items-center justify-between gap-2 text-[13px] font-semibold"><span className="flex items-center gap-2"><Icon className={`h-3.5 w-3.5 ${muted}`} />{label}</span>{theme === value && <Check className="h-4 w-4 text-[#B86B3C]" />}</span><span className={`mt-1.5 block text-[11px] leading-relaxed ${muted}`}>{description}</span>
            </button>)}</div>
          </section>
          <section id="device-data" className={`${card} scroll-mt-6 p-5 sm:p-7`} aria-labelledby="device-heading">
            <div className="mb-6 flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#7A8B6F]/15 text-[#7A8B6F]"><HardDrive className="h-5 w-5" /></span><div><h2 id="device-heading" className="sora text-[18px] font-semibold">Device &amp; data</h2><p className={`mt-1 text-[12px] leading-relaxed ${muted}`}>Your work stays close, even when you’re offline.</p></div></div>
            <div className={`rounded-xl border p-4 ${line} ${isLight ? "bg-[#FAF8F5]" : "bg-[#101110]"}`}><p className="flex items-center gap-2 text-[13px] font-medium"><CheckCircle2 className="h-4 w-4 text-[#7A8B6F]" />Offline-first by default</p><p className={`mt-2 text-[12px] leading-relaxed ${muted}`}>Previously opened documents can retain local drafts. Synchronization requires a connection, valid session and access. Local copies are not encrypted.</p></div>
            <div className={`mt-5 flex flex-col gap-3 border-b pb-5 sm:flex-row sm:items-center sm:justify-between ${line}`}><div><h3 className="text-[13px] font-semibold">Export your work</h3><p className={`mt-1 text-[12px] leading-relaxed ${muted}`}>Open a document and choose Export for its available formats.</p></div><Link href="/app" className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border px-4 text-[12px] font-medium hover:bg-[#B86B3C]/10 ${line}`}>Go to documents<ArrowUpRight className="h-3.5 w-3.5" /></Link></div>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><h3 className="text-[13px] font-semibold">Clear offline data</h3><p className={`mt-1 max-w-[380px] text-[12px] leading-relaxed ${muted}`}>Remove this account’s local copies. Unsynced edits will be lost.</p></div><button type="button" disabled={clearing} onClick={() => void clearLocalData()} className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/25 bg-red-500/5 px-4 text-[12px] font-medium ${isLight ? "text-[#A32626]" : "text-[#FFA5A5]"} hover:bg-red-500/10 disabled:opacity-50`}><Trash2 className="h-3.5 w-3.5" />Clear local data</button></div>
            {(cleanupStatus || accountStoragePaused(user.id)) && <p className={`mt-2 text-[12px] ${muted}`} role="status">{cleanupStatus || "Offline data cleanup is pending."}</p>}
            {legacyDrafts && <p className={`mt-2 text-[12px] ${muted}`}>Older offline copies are retained separately. Keep this browser profile if you need to recover a draft whose original account can be verified.</p>}
          </section>
          <section className={`${card} p-5 sm:p-7`} aria-labelledby="danger-heading">
            <h2 id="danger-heading" className="sora text-[18px] font-semibold">Danger Zone</h2>
            <p className={`mb-4 mt-2 text-sm ${muted}`}>Permanently delete your account and the documents you own, including documents shared with other people.</p>
            <button type="button" disabled={!validated || clearing} onClick={() => setDeleting(true)}
              className={`min-h-11 rounded-xl border border-red-500/30 px-4 text-sm font-medium hover:bg-red-500/10 disabled:opacity-50 ${isLight ? "text-[#A32626]" : "text-[#FFA5A5]"}`}>Delete Account</button>
          </section>
        </div>
      </div>
    </main>
  </div>;
}
