"use client";

import React, { useCallback, useEffect, useState } from "react";
import { X, History, RotateCcw, Plus } from "lucide-react";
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
  const [busy, setBusy] = useState(false);
  const [now] = useState<number>(() => Date.now());
  const isOwner = role === "owner";

  const load = useCallback(async () => {
    try {
      setSnaps((await api.snapshots(docId)).snapshots);
    } catch {
      /* offline */
    }
  }, [docId]);

  useEffect(() => {
    load();
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) return toast("You're offline — snapshots need a connection");
    setBusy(true);
    try {
      await api.createSnapshot(docId, name);
      setName("");
      toast("Snapshot created");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create snapshot");
    } finally {
      setBusy(false);
    }
  };

  const restore = async (s: SnapshotInfo) => {
    if (!isOnline) return toast("You're offline — restoring needs a connection");
    if (
      !(await confirmDialog({
        title: "Restore snapshot?",
        description: `Restore “${s.name}”? The current document will be replaced for everyone. A safety snapshot is saved first.`,
        confirmLabel: "Restore snapshot",
      }))
    )
      return;
    setBusy(true);
    try {
      await api.restoreSnapshot(docId, s.id);
      toast(`Restored “${s.name}”`);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not restore");
    } finally {
      setBusy(false);
    }
  };

  const card = isLight ? "bg-white text-[#1E1F1D] border-[rgba(0,0,0,0.1)]" : "bg-[#171816] text-[#F1EBDD] border-[rgba(241,235,221,0.1)]";
  const field = isLight
    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
    : "border-[rgba(241,235,221,0.1)] bg-[#101110] text-[#F1EBDD]";
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/55 p-4" onMouseDown={onClose}>
      {dialog}
      <div
        role="dialog"
        aria-label="Version history"
        className={`w-full max-w-[460px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-5 shadow-2xl ${card}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-1">
          <h3 className="sora text-[16px] font-bold flex items-center gap-2">
            <History className="h-4 w-4 text-[#B86B3C]" />
            Version history
          </h3>
          <button onClick={onClose} className={`p-1 rounded ${muted} hover:text-[#B86B3C]`} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className={`text-[12px] mb-4 ${muted}`}>
          Snapshots are manual checkpoints — not a copy of every keystroke.
        </p>

        {isOwner ? (
          <form onSubmit={create} className="flex gap-2 mb-4">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Snapshot name (e.g. Final Draft)"
              maxLength={80}
              className={`flex-1 min-w-0 rounded-lg border px-3 py-2 text-[13px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${field}`}
            />
            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-[#B86B3C] px-3 text-[12.5px] font-semibold text-white hover:bg-[#a75f35] disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" />
              Create
            </button>
          </form>
        ) : (
          <p className={`text-[12.5px] mb-4 ${muted}`}>Only the owner can create or restore snapshots.</p>
        )}

        {snaps.length === 0 ? (
          <p className={`text-[13px] py-6 text-center ${muted}`}>No snapshots yet.</p>
        ) : (
          <ul className="space-y-2 max-h-[300px] overflow-y-auto">
            {snaps.map((s) => (
              <li
                key={s.id}
                className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${
                  isLight ? "border-[rgba(0,0,0,0.08)]" : "border-[rgba(241,235,221,0.08)]"
                }`}
              >
                <div className="min-w-0 leading-tight">
                  <div className="text-[13px] font-semibold truncate">{s.name}</div>
                  <div className={`text-[11px] mt-0.5 ${muted}`}>
                    {relativeTime(s.createdAt, now)} · {s.createdBy}
                  </div>
                </div>
                {isOwner && (
                  <button
                    onClick={() => restore(s)}
                    disabled={busy}
                    className="flex items-center gap-1 rounded-lg border border-[#B86B3C]/40 px-2.5 py-1 text-[11.5px] font-medium text-[#B86B3C] hover:bg-[#B86B3C]/10 disabled:opacity-60"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Restore
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
