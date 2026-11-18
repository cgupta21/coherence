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
  const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B86B3C] focus-visible:ring-offset-2";

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/55 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {dialog}
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Version history"
        aria-describedby={`${id}-description`}
        tabIndex={-1}
        className={`w-full max-w-[560px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-5 sm:p-6 shadow-2xl outline-none ${card}`}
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
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#B86B3C]/15 text-[#B86B3C]">
              <History className="h-5 w-5" />
            </div>
            <h2 className="sora text-[20px] font-semibold">Version history</h2>
          </div>
          <button onClick={onClose} className={`p-2 rounded-lg hover:bg-[#B86B3C]/10 ${muted} ${focus}`} aria-label="Close version history">
            <X className="h-5 w-5" />
          </button>
        </div>
        <p id={`${id}-description`} className={`text-[13px] leading-relaxed mb-5 ${muted}`}>
          Save a copy of your document here so you can return to it later. A saved copy is called a version (or snapshot).
        </p>

        {!isOnline && (
          <p role="status" className={`flex items-start gap-2 rounded-xl border p-3 mb-4 text-[13px] leading-relaxed ${border} ${subtle}`}>
            <WifiOff className="h-4 w-4 shrink-0 mt-0.5" />
            You’re offline. Connect to the internet to view, save, restore or delete versions.
          </p>
        )}

        {isOwner ? (
          <form onSubmit={create} className={`rounded-xl border p-4 mb-5 ${border} ${subtle}`}>
            <h3 className="text-[14px] font-semibold mb-1">Save your current document</h3>
            <p id={`${id}-name-help`} className={`text-[12px] leading-relaxed mb-3 ${muted}`}>
              Versions are saved when you choose “Save version”. Give it a name you’ll recognize, or leave it blank for a date and time.
            </p>
            <label htmlFor={`${id}-name`} className="block text-[12px] font-medium mb-1.5">Version name <span className={muted}>(optional)</span></label>
            <div className="flex flex-col min-[420px]:flex-row gap-2">
              <input
                id={`${id}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Before review or Final draft"
                maxLength={80}
                disabled={disabled}
                aria-describedby={`${id}-name-help`}
                className={`flex-1 min-w-0 h-11 rounded-lg border px-3 text-[13px] outline-none focus:ring-2 focus:ring-[#B86B3C]/40 disabled:opacity-60 ${field}`}
              />
              <button type="submit" disabled={disabled} className={`flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#B86B3C] px-4 text-[13px] font-semibold text-white hover:bg-[#a75f35] disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}>
                {pending?.kind === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                {pending?.kind === "save" ? "Saving…" : "Save version"}
              </button>
            </div>
          </form>
        ) : (
          <p className={`text-[13px] rounded-xl border p-3 mb-5 leading-relaxed ${border} ${subtle} ${muted}`}>
            You can view saved versions. Only the document owner can save, restore or delete them.
          </p>
        )}

        <div className="flex items-center justify-between gap-2 mb-2">
          <h3 className="text-[14px] font-semibold">Saved versions{snaps.length > 0 ? ` (${snaps.length})` : ""}</h3>
          <span className={`text-[11px] ${muted}`}>Newest first</span>
        </div>
        {snaps.length > 0 && <p className={`text-[12px] leading-relaxed mb-3 ${muted}`}>Restore brings back a saved copy. Delete removes only that copy.</p>}

        {loading && snaps.length === 0 ? (
          <p role="status" className={`flex items-center justify-center gap-2 text-[13px] py-8 ${muted}`}><Loader2 className="h-4 w-4 animate-spin" />Loading saved versions…</p>
        ) : loadError && isOnline ? (
          <div role="alert" className={`rounded-xl border p-4 mb-3 text-[13px] ${border}`}>
            <p className={muted}>Couldn’t load saved versions. Please try again.</p>
            <button onClick={() => void load()} disabled={loading || !!pending} className={`mt-2 rounded-lg px-3 py-2 font-semibold text-[#B86B3C] hover:bg-[#B86B3C]/10 disabled:opacity-50 ${focus}`}>{loading ? "Loading…" : "Try again"}</button>
          </div>
        ) : snaps.length === 0 && isOnline ? (
          <div className={`rounded-xl border border-dashed p-6 text-center ${border}`}>
            <History className={`h-6 w-6 mx-auto mb-2 ${muted}`} />
            <p className="text-[14px] font-medium mb-1">No saved versions yet</p>
            <p className={`text-[12px] leading-relaxed ${muted}`}>{isOwner ? "Save your first version above before making big changes." : "Saved versions will appear here when the owner creates one."}</p>
          </div>
        ) : null}

        {snaps.length > 0 && (
          <ul aria-label="Saved versions" className="space-y-2 max-h-[320px] overflow-y-auto">
            {snaps.map((s) => (
              <li key={s.id} className={`rounded-xl border p-3.5 ${border}`}>
                <div className="text-[14px] font-semibold break-words">{s.name}</div>
                <p className={`text-[12px] mt-1 leading-relaxed ${muted}`}>
                  <time dateTime={new Date(s.createdAt).toISOString()} title={new Date(s.createdAt).toLocaleString()}>{relativeTime(s.createdAt, now)}</time> · Saved by {s.createdBy}
                </p>
                {isOwner && (
                  <div className="flex flex-wrap items-center gap-2 mt-3">
                    <button onClick={() => void restore(s)} disabled={disabled} aria-label={`Restore version: ${s.name}`} className={`flex h-9 items-center gap-1.5 rounded-lg border border-[#B86B3C]/40 px-3 text-[12px] font-medium text-[#B86B3C] hover:bg-[#B86B3C]/10 disabled:opacity-50 disabled:cursor-not-allowed ${focus}`}>
                      <RotateCcw className="h-3.5 w-3.5" />
                      {pending?.kind === "restore" && pending.id === s.id ? "Restoring…" : "Restore version"}
                    </button>
                    <button onClick={() => void remove(s)} disabled={disabled} aria-label={`Delete version: ${s.name}`} className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed ${muted} ${focus}`}>
                      <Trash2 className="h-3.5 w-3.5" />
                      {pending?.kind === "delete" && pending.id === s.id ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className={`flex items-start gap-2 text-[12px] leading-relaxed mt-4 ${muted}`}>
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[#B86B3C]" />
          Restoring saves a backup of your current document first. You can restore that backup if you change your mind.
        </p>
      </div>
    </div>
  );
};
