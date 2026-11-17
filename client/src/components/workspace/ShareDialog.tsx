"use client";

import React, { useCallback, useEffect, useState } from "react";
import { X, UserPlus, Trash2, Crown } from "lucide-react";
import { api, type Collaborator, type Role } from "@/lib/api";
import { colorFor } from "@/lib/sync/useCollabDoc";

interface Props {
  docId: string;
  role: Role;
  currentUserId: string;
  isLight: boolean;
  isOnline: boolean;
  onClose: () => void;
  onChanged: () => void;
  toast: (m: string) => void;
}

export const ShareDialog: React.FC<Props> = ({
  docId,
  role,
  currentUserId,
  isLight,
  isOnline,
  onClose,
  onChanged,
  toast,
}) => {
  const [people, setPeople] = useState<Collaborator[]>([]);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"viewer" | "editor">("editor");
  const [busy, setBusy] = useState(false);
  const isOwner = role === "owner";

  const load = useCallback(async () => {
    try {
      setPeople((await api.collaborators(docId)).collaborators);
    } catch {
      /* offline */
    }
  }, [docId]);

  useEffect(() => {
    load();
  }, [load]);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    if (!isOnline) return toast("You're offline — sharing needs a connection");
    setBusy(true);
    try {
      await api.invite(docId, email.trim(), inviteRole);
      toast(`Invited ${email.trim()} as ${inviteRole}`);
      setEmail("");
      await load();
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not invite");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (userId: string) => {
    if (!isOnline) return toast("You're offline — sharing needs a connection");
    try {
      await api.removeCollaborator(docId, userId);
      await load();
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove");
    }
  };

  const card = isLight ? "bg-white text-[#1E1F1D] border-[rgba(0,0,0,0.1)]" : "bg-[#171816] text-[#F1EBDD] border-[rgba(241,235,221,0.1)]";
  const field = isLight
    ? "border-[rgba(0,0,0,0.12)] bg-[#FAF8F5] text-[#1E1F1D]"
    : "border-[rgba(241,235,221,0.1)] bg-[#101110] text-[#F1EBDD]";
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/55 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="Share document"
        className={`w-full max-w-[460px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-5 shadow-2xl ${card}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="sora text-[16px] font-bold">Share document</h3>
          <button onClick={onClose} className={`p-1 rounded ${muted} hover:text-[#B86B3C]`} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        {isOwner ? (
          <form onSubmit={invite} className="flex gap-2 mb-4">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@email.com"
              className={`flex-1 min-w-0 rounded-lg border px-3 py-2 text-[13px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${field}`}
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as "viewer" | "editor")}
              className={`rounded-lg border px-2 text-[12.5px] outline-none ${field}`}
            >
              <option value="editor">Editor</option>
              <option value="viewer">Viewer</option>
            </select>
            <button
              type="submit"
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-[#B86B3C] px-3 text-[12.5px] font-semibold text-white hover:bg-[#a75f35] disabled:opacity-60"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Invite
            </button>
          </form>
        ) : (
          <p className={`text-[12.5px] mb-4 ${muted}`}>Only the owner can invite people or change roles.</p>
        )}

        <ul className="space-y-2 max-h-[260px] overflow-y-auto">
          {people.map((p) => (
            <li key={p.userId} className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="h-8 w-8 shrink-0 rounded-full grid place-items-center text-[11px] font-bold text-[#101110]"
                  style={{ backgroundColor: colorFor(p.userId) }}
                >
                  {p.name[0]?.toUpperCase()}
                </div>
                <div className="min-w-0 leading-tight">
                  <div className="text-[13px] font-medium truncate">
                    {p.name} {p.userId === currentUserId && <span className={muted}>(you)</span>}
                  </div>
                  <div className={`text-[11px] truncate ${muted}`}>{p.email}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                    p.role === "owner" ? "text-[#B86B3C]" : muted
                  }`}
                >
                  {p.role === "owner" && <Crown className="h-3 w-3" />}
                  {p.role.charAt(0).toUpperCase() + p.role.slice(1)}
                </span>
                {isOwner && p.role !== "owner" && (
                  <button
                    onClick={() => remove(p.userId)}
                    className="p-1 rounded text-red-400 hover:bg-red-500/10"
                    title="Remove access"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <p className={`mt-4 text-[11.5px] leading-snug ${muted}`}>
          People need a Coherence account with that email. Viewers can read live changes but cannot edit.
        </p>
      </div>
    </div>
  );
};
