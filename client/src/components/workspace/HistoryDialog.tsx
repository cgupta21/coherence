"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { X, History, RotateCcw, Plus, Trash2, ShieldCheck, WifiOff, Loader2 } from "lucide-react";
import { api, type Role, type SnapshotInfo } from "@/lib/api";
import { relativeTime } from "@/lib/time";
import { useAppDialog } from "@/components/common/AppDialog";

interface Props {
  docId: string;
  role: Role;
  isLight: boolean;
  isOnline: boolean;
  onClose: () => void;
  toast: (m: string) => void;
}

export const HistoryDialog: React.FC<Props> = ({ docId, role, isLight, isOnline, onClose, toast }) => {
  const { confirmDialog, dialog } = useAppDialog(isLight);
  const [snaps, setSnaps] = useState<SnapshotInfo[]>([]);
  const [name, setName] = useState("");
  const [pending, setPending] = useState<{ kind: "save" | "restore" | "delete"; id?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [now] = useState<number>(() => Date.now());
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const isOwner = role === "owner";
  const disabled = !!pending || !isOnline;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setSnaps((await api.snapshots(docId)).snapshots);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    if (isOnline) void load();
    else setLoading(false);
  }, [load, isOnline]);

  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || disabled) return;
    setPending({ kind: "save" });
    try {
      await api.createSnapshot(docId, name.trim());
      setName("");
      toast("Version saved. You can restore it from this list.");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save this version. Please try again.");
    } finally {
      setPending(null);
    }
  };

  const restore = async (s: SnapshotInfo) => {
    if (!isOwner || disabled) return;
    setPending({ kind: "restore", id: s.id });
    try {
      if (!(await confirmDialog({
        title: "Restore this version?",
        description: `“${s.name}” will replace the current document for everyone. We’ll save a backup of the current document first, so you can bring it back from this list.`,
        confirmLabel: "Restore version",
      }))) return;
      await api.restoreSnapshot(docId, s.id);
      toast(`Restored “${s.name}”. Your previous work is saved as a backup.`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not restore this version. Please try again.");
    } finally {
      setPending(null);
      panel.current?.focus();
    }
  };

  const remove = async (s: SnapshotInfo) => {
    if (!isOwner || disabled) return;
    setPending({ kind: "delete", id: s.id });
    try {
      if (!(await confirmDialog({
        title: "Delete this saved version?",
        description: `“${s.name}” will be permanently removed from version history. Your current document will stay as it is. You won’t be able to restore this saved version after deleting it.`,
        confirmLabel: "Delete version",
        danger: true,
      }))) return;
      await api.deleteSnapshot(docId, s.id);
      setSnaps((current) => current.filter((snap) => snap.id !== s.id));
      toast("Saved version deleted. Your current document is unchanged.");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete this version. Please try again.");
    } finally {
      setPending(null);
      panel.current?.focus();
    }
  };

  const card = isLight ? "bg-white text-[#1E1F1D] border-black/10" : "bg-[#171816] text-[#F1EBDD] border-[rgba(241,235,221,0.1)]";
  const field = isLight ? "border-black/12 bg-white" : "border-[rgba(241,235,221,0.12)] bg-[#101110]";
  const muted = isLight ? "text-[#6B685F]" : "text-[#ADA99F]";
  const border = isLight ? "border-black/10" : "border-[rgba(241,235,221,0.1)]";
  const subtle = isLight ? "bg-[#FAF8F5]" : "bg-[#1D1E1B]";
  const rowHover = isLight ? "hover:bg-[#FAF8F5]" : "hover:bg-[#F1EBDD]/[0.03]";
  const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B86B3C]";

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/55 backdrop-blur-sm p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {dialog}
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Version history"
        aria-describedby={`${id}-description`}
        tabIndex={-1}
        className={`flex w-full max-w-[600px] max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-2xl border shadow-2xl outline-none ${card}`}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
          if (e.key === "Tab") {
            const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"));
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last?.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
          }
        }}
      >
        <header className={`flex shrink-0 items-start justify-between gap-3 border-b px-5 py-5 sm:px-6 ${border}`}>
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#B86B3C]/10 text-[#B86B3C]">
              <History aria-hidden="true" className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0">
              <h2 className="sora text-[18px] font-semibold leading-6 tracking-tight">Version history</h2>
              <p id={`${id}-description`} className={`mt-1 text-[12px] leading-5 ${muted}`}>
                Save and restore earlier versions of your document.
              </p>
            </div>
          </div>
          <button onClick={onClose} className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors hover:bg-[#B86B3C]/10 ${muted} ${focus}`} aria-label="Close version history">
            <X aria-hidden="true" className="h-[18px] w-[18px]" />
          </button>
        </header>

        <div className="sidebar-scroll min-h-0 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
          {!isOnline && (
            <p role="status" className={`flex items-start gap-2 rounded-lg border p-3 mb-4 text-[12px] leading-5 ${border} ${subtle}`}>
              <WifiOff aria-hidden="true" className="h-4 w-4 shrink-0 mt-0.5" />
              You’re offline. Connect to the internet to view, save, restore or delete versions.
            </p>
          )}

          {isOwner ? (
            <form onSubmit={create} className={`mb-5 border-b pb-5 ${border}`}>
              <label htmlFor={`${id}-name`} className="mb-2 block text-[13px] font-medium">Version name <span className={`ml-1 text-[12px] font-normal ${muted}`}>(optional)</span></label>
              <div className="flex flex-col min-[480px]:flex-row gap-2">
                <input
                  id={`${id}-name`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Before review"
                  maxLength={80}
                  disabled={disabled}
                  aria-describedby={`${id}-name-help`}
                  className={`flex-1 min-w-0 h-10 rounded-lg border px-3 text-[13px] outline-none transition-shadow placeholder:text-[#8A877E] focus:border-[#B86B3C]/60 focus:ring-2 focus:ring-[#B86B3C]/20 disabled:opacity-60 ${field}`}
                />
                <button type="submit" disabled={disabled} className={`flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#B86B3C] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#a75f35] disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}>
                  {pending?.kind === "save" ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Plus aria-hidden="true" className="h-4 w-4" />}
                  {pending?.kind === "save" ? "Saving…" : "Save version"}
                </button>
              </div>
              <p id={`${id}-name-help`} className={`mt-2 text-[11px] leading-4 ${muted}`}>
                Leave blank to use the date and time.
              </p>
            </form>
          ) : (
            <p className={`mb-5 border-b pb-4 text-[12px] leading-5 ${border} ${muted}`}>
              Only the document owner can save, restore or delete versions.
            </p>
          )}

          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <h3 className="text-[13px] font-semibold">Saved versions</h3>
              {snaps.length > 0 && <span className={`rounded-md px-1.5 py-0.5 text-[11px] leading-4 ${subtle} ${muted}`}>{snaps.length}</span>}
            </div>
            <span className={`text-[11px] ${muted}`}>Newest first</span>
          </div>

          {loading && snaps.length === 0 ? (
            <p role="status" className={`flex items-center justify-center gap-2 text-[12px] py-8 ${muted}`}><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading saved versions…</p>
          ) : loadError && isOnline ? (
            <div role="alert" className={`rounded-lg border p-4 mb-3 text-[12px] ${border}`}>
              <p className={muted}>Couldn’t load saved versions. Please try again.</p>
              <button onClick={() => void load()} disabled={loading || !!pending} className={`mt-2 rounded-lg px-3 py-2 font-semibold text-[#B86B3C] hover:bg-[#B86B3C]/10 disabled:opacity-50 ${focus}`}>{loading ? "Loading…" : "Try again"}</button>
            </div>
          ) : snaps.length === 0 && isOnline ? (
            <div className={`rounded-lg border border-dashed px-4 py-8 text-center ${border}`}>
              <History aria-hidden="true" className={`h-6 w-6 mx-auto mb-3 ${muted}`} />
              <p className="text-[13px] font-medium mb-1">No saved versions yet</p>
              <p className={`text-[12px] leading-relaxed ${muted}`}>{isOwner ? "Save your first version above before making big changes." : "Saved versions will appear here when the owner creates one."}</p>
            </div>
          ) : null}

          {snaps.length > 0 && (
            <ul aria-label="Saved versions" className={`overflow-hidden rounded-xl border ${border}`}>
              {snaps.map((s) => (
                <li key={s.id} className={`flex min-w-0 flex-col gap-3 border-b px-4 py-3.5 last:border-b-0 min-[540px]:flex-row min-[540px]:items-center min-[540px]:justify-between transition-colors ${border} ${rowHover}`}>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium leading-5 [overflow-wrap:anywhere]">{s.name}</div>
                    <p className={`text-[11px] mt-1 leading-4 [overflow-wrap:anywhere] ${muted}`}>
                      <time dateTime={new Date(s.createdAt).toISOString()} title={new Date(s.createdAt).toLocaleString()}>{relativeTime(s.createdAt, now)}</time> · {s.createdBy}
                    </p>
                  </div>
                  {isOwner && (
                    <div className="flex shrink-0 items-center gap-1 self-end min-[540px]:self-auto">
                      <button onClick={() => void restore(s)} disabled={disabled} aria-label={`Restore version: ${s.name}`} className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium text-[#B86B3C] transition-colors hover:bg-[#B86B3C]/10 disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}>
                        {pending?.kind === "restore" && pending.id === s.id ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />}
                        {pending?.kind === "restore" && pending.id === s.id ? "Restoring…" : "Restore"}
                      </button>
                      <button onClick={() => void remove(s)} disabled={disabled} aria-label={`Delete version: ${s.name}`} title={`Delete version: ${s.name}`} className={`grid h-8 w-8 shrink-0 place-items-center rounded-md transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed ${muted} ${focus}`}>
                        {pending?.kind === "delete" && pending.id === s.id ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer className={`flex shrink-0 items-start gap-2 border-t px-5 py-3 text-[11px] leading-5 sm:px-6 ${border} ${subtle} ${muted}`}>
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B3C]" />
          Your current document is backed up before restoring a version.
        </footer>
      </div>
    </div>
  );
};
