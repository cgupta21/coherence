"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { API_URL } from "@/lib/config";
import { useAuth } from "@/context/AuthContext";

export function DeleteAccountDialog({ isLight, onClose }: { isLight: boolean; onClose: () => void }) {
  const { user, deleteAccount } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const provider = user?.provider === "google" || user?.provider === "github" ? user.provider : null;

  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    element.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || confirmation !== "DELETE" || (!provider && !password)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try { await deleteAccount(confirmation, provider ? undefined : password); }
    catch (cause) {
      setError(cause instanceof Error ? cause.message : "Account deletion could not be confirmed");
      setPassword("");
      setBusy(false);
      submitting.current = false;
    }
  }

  const field = `mt-1 w-full rounded-xl border px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-[#B86B3C] ${isLight ? "border-black/20 bg-white" : "border-white/20 bg-[#101110]"}`;
  return <dialog ref={dialog} aria-labelledby="delete-title" aria-describedby="delete-description"
    onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}
    className={`m-auto w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-5 shadow-2xl backdrop:bg-black/65 sm:p-7 ${isLight ? "border-black/15 bg-[#FAF8F5] text-[#1E1F1D]" : "border-white/15 bg-[#171816] text-[#F1EBDD]"}`}>
    <h2 id="delete-title" className="sora mb-3 text-xl font-semibold">Permanently delete your account?</h2>
    <p id="delete-description" className="text-sm leading-relaxed">Your profile, sign-in details, workspaces, and all documents you own will be deleted, including shared documents and their content, chat, media and versions. Your messages, uploads and saved versions on other people’s documents will also be removed. Their documents and shared edits remain.</p>
    <p className="mt-3 text-sm leading-relaxed">This browser will clear your offline drafts. Backups, exports and offline copies on other devices may remain. This action cannot be undone.</p>
    <p className="mt-3 break-all text-sm font-medium">{user?.email}</p>
    <form onSubmit={submit} aria-busy={busy} className="mt-4 space-y-4">
      {provider ? <p className="text-sm leading-relaxed">
        Deletion requires a {provider === "google" ? "Google" : "GitHub"} sign-in within the last five minutes.
        {!busy && <> <a className="underline" href={API_URL + "/api/auth/" + provider}>Sign in again</a> and return to Profile.</>}
      </p> : <label className="block text-sm font-medium">
        Current password
        <input type="password" autoComplete="current-password" required maxLength={1024} disabled={busy}
          value={password} onChange={event => setPassword(event.target.value)} className={field} />
      </label>}
      <label className="block text-sm font-medium">
        Type DELETE to confirm
        <input type="text" autoComplete="off" spellCheck={false} required maxLength={6} disabled={busy}
          value={confirmation} onChange={event => setConfirmation(event.target.value)} className={field} />
      </label>
      {error && <p role="alert" className={isLight ? "text-sm text-[#A32626]" : "text-sm text-[#FFA5A5]"}>{error}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button data-cancel type="button" disabled={busy} onClick={onClose} className="min-h-11 rounded-xl border border-current/20 px-4 text-sm">Cancel</button>
        <button type="submit" disabled={busy || confirmation !== "DELETE" || (!provider && !password)}
          className="min-h-11 rounded-xl bg-[#A32626] px-4 text-sm font-semibold text-white hover:bg-[#861E1E] disabled:opacity-50">
          {busy ? "Deleting account…" : "Delete account permanently"}
        </button>
      </div>
    </form>
  </dialog>;
}
