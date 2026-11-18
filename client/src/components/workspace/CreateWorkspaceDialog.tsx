"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderPlus, Loader2, X } from "lucide-react";

interface Props {
  isLight: boolean;
  isOnline: boolean;
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
  initialName?: string;
}

export function CreateWorkspaceDialog({ isLight, isOnline, onCreate, onClose, initialName }: Props) {
  const renaming = initialName !== undefined;
  const [name, setName] = useState(initialName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const id = useId();

  useEffect(() => {
    const previousFocus = document.activeElement;
    input.current?.focus();
    if (renaming) input.current?.select();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [renaming]);

  const close = () => {
    if (!inFlight.current) onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = name.trim();
    if (!value || !isOnline || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await onCreate(value);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${renaming ? "rename" : "create"} the workspace. Please try again.`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const card = isLight
    ? "bg-[#FAF8F5] text-[#1E1F1D] border-black/10"
    : "bg-[#171816] text-[#F1EBDD] border-[rgba(241,235,221,0.1)]";
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";

  return createPortal(
    <div
      className="fixed inset-0 z-[100] grid place-items-center bg-black/60 backdrop-blur-sm p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        aria-busy={busy}
        className={`w-full max-w-[420px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-6 shadow-2xl ${card}`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === "Tab") {
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
              "button:not(:disabled), input:not(:disabled)"
            ));
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (!first) {
              event.preventDefault();
            } else if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div className="h-11 w-11 grid place-items-center rounded-xl bg-[#B86B3C]/15 text-[#B86B3C]">
            <FolderPlus className="h-5 w-5" />
          </div>
          <button
            type="button"
            aria-label={renaming ? "Close rename workspace" : "Close create workspace"}
            disabled={busy}
            onClick={close}
            className={`p-1.5 rounded-lg hover:bg-[#B86B3C]/10 hover:text-[#B86B3C] disabled:opacity-40 ${muted}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <h2 id={`${id}-title`} className="sora text-[20px] font-semibold mb-1.5">{renaming ? "Rename workspace" : "Create workspace"}</h2>
        <p id={`${id}-description`} className={`text-[13px] leading-relaxed mb-6 ${muted}`}>
          {renaming ? "Choose a new name for this workspace." : "Keep related documents together in one place."}
        </p>
        <form onSubmit={submit}>
          <label htmlFor={`${id}-name`} className="block text-[13px] font-medium mb-2">Workspace name</label>
          <input
            ref={input}
            id={`${id}-name`}
            value={name}
            onChange={(event) => { setName(event.target.value); setError(""); }}
            placeholder="e.g. Design team"
            maxLength={60}
            required
            readOnly={busy}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
            className={`w-full h-11 rounded-xl border px-3 text-[14px] outline-none focus:border-[#B86B3C] focus:ring-2 focus:ring-[#B86B3C]/20 read-only:opacity-60 ${
              isLight ? "border-black/12 bg-white placeholder:text-[#6B685F]/60" : "border-[rgba(241,235,221,0.12)] bg-[#101110] placeholder:text-[#98958A]/60"
            }`}
          />
          {error && <p id={`${id}-error`} role="alert" className="mt-2 text-[12px] text-red-500">{error}</p>}
          {!isOnline && <p role="status" className={`mt-2 text-[12px] ${muted}`}>You&apos;re offline. Connect to {renaming ? "rename" : "create"} a workspace.</p>}
          <div className="flex justify-end gap-2.5 mt-6">
            <button
              type="button"
              disabled={busy}
              onClick={close}
              className={`h-10 rounded-xl border px-4 text-[13px] font-medium hover:bg-[#B86B3C]/5 disabled:opacity-40 ${isLight ? "border-black/10" : "border-[rgba(241,235,221,0.1)]"}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim() || !isOnline || (renaming && name.trim() === initialName)}
              className="h-10 flex items-center justify-center gap-2 rounded-xl bg-[#B86B3C] px-4 text-[13px] font-semibold text-white hover:bg-[#a75f35] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {renaming ? busy ? "Saving…" : "Save changes" : busy ? "Creating…" : "Create workspace"}
            </button>
          </div>
        </form>
      </section>
    </div>,
    document.body
  );
}
