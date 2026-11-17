"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { Upload, X, Check } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { AVATAR_ACCEPT, AVATAR_PRESETS, DEFAULT_AVATAR, prepareAvatar } from "@/lib/avatars";
import { FileTransferProgress, useFileTransfers } from "@/components/workspace/FileTransferProgress";
import { UserAvatar } from "@/components/common/UserAvatar";

export function AvatarPicker({ avatar, name, isLight, onClose, onSaved }: {
  avatar?: string | null;
  name: string;
  isLight: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { updateProfile, uploadAvatar, validated } = useAuth();
  const panel = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { transfers, startTransfer } = useFileTransfers();
  const id = useId();
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  const save = async (file?: File, preset?: string | null) => {
    if (pending.current || !validated) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const transfer = startTransfer(file ? file.name : "Saving avatar…");
    try {
      if (file) {
        transfer.update(`Preparing ${file.name}…`);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await uploadAvatar(await prepareAvatar(file), transfer.upload);
      } else {
        await updateProfile({ avatar: preset ?? null });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your avatar. Please try again.");
    } finally {
      transfer.finish();
      pending.current = false;
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] grid place-items-center bg-black/60 backdrop-blur-sm p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section ref={panel} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
        aria-busy={busy} className={`w-full max-w-[540px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-6 shadow-2xl ${
          isLight ? "bg-[#FAF8F5] text-[#1E1F1D] border-black/10" : "bg-[#171816] text-[#F1EBDD] border-white/10"
        }`} onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
          if (event.key === "Tab") {
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)"));
            const first = controls[0]; const last = controls.at(-1);
            if (!first) event.preventDefault();
            else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
          }
        }}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={`${id}-title`} className="sora text-[21px] font-semibold">Choose your avatar</h2>
            <p id={`${id}-description`} className={`mt-2 text-[13px] leading-relaxed ${muted}`}>Pick a character or upload your own picture.</p>
          </div>
          <button type="button" aria-label="Close avatar picker" disabled={busy} onClick={onClose}
            className={`rounded-lg p-1.5 hover:bg-[#B86B3C]/10 disabled:opacity-40 ${muted}`}><X className="h-4 w-4" /></button>
        </div>
        <div className="flex items-center gap-4 my-6">
          <UserAvatar avatar={avatar} name={name} size={72} className="ring-2 ring-[#B86B3C]/30" />
          <div><p className="text-[14px] font-medium">Your current avatar</p><p className={`text-[12px] mt-1 ${muted}`}>Shown on your profile and in your workspace.</p></div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {AVATAR_PRESETS.map((preset) => {
            const selected = (avatar || DEFAULT_AVATAR) === preset.src;
            return <button key={preset.src} type="button" aria-label={`Use ${preset.name} avatar`} aria-pressed={selected}
              disabled={busy || !validated} onClick={() => void save(undefined, preset.src)}
              className={`relative flex flex-col items-center gap-2 rounded-xl border p-3 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                selected ? "border-[#B86B3C] bg-[#B86B3C]/10" : isLight ? "border-black/10 hover:border-[#B86B3C]" : "border-white/10 hover:border-[#B86B3C]"
              }`}>
              <Image src={preset.src} alt="" width={72} height={72} unoptimized className="rounded-full" />
              <span>{preset.name}</span>
              {selected && <Check className="absolute right-1.5 top-1.5 h-3.5 w-3.5 text-[#B86B3C]" />}
            </button>;
          })}
        </div>
        <div className={`mt-6 pt-5 border-t ${isLight ? "border-black/10" : "border-white/10"}`}>
          <input ref={picker} type="file" accept={AVATAR_ACCEPT} tabIndex={-1} className="hidden" aria-label="Upload avatar image"
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void save(file); }} />
          <button type="button" disabled={busy || !validated} onClick={() => picker.current?.click()}
            className="w-full flex items-center justify-center gap-2 rounded-xl px-4 py-3 bg-[#B86B3C] text-white text-[13px] font-semibold hover:bg-[#a75f35] disabled:opacity-50 disabled:cursor-not-allowed">
            <Upload className="h-4 w-4" />Upload a picture
          </button>
          <p className={`mt-2 text-center text-[11px] leading-relaxed ${muted}`}>PNG, JPG, WebP, GIF or AVIF · up to 10 MB. Pictures are cropped to a square.</p>
          <button type="button" disabled={busy || !validated} onClick={() => void save(undefined, null)}
            className={`block mx-auto mt-4 text-[12px] hover:text-[#B86B3C] disabled:opacity-50 ${muted}`}>Use default avatar</button>
        </div>
        <div className="mt-4 overflow-hidden rounded-lg"><FileTransferProgress transfers={transfers} isLight={isLight} /></div>
        {!validated && <p role="status" className="mt-4 text-[12px] text-[#B86B3C]">Connect to the internet to update your avatar.</p>}
        {error && <p role="alert" className="mt-4 text-[13px] text-red-500">{error}</p>}
      </section>
    </div>, document.body,
  );
}
