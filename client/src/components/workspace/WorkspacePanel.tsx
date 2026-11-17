"use client";

import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";

/** Keep side panels mounted so a mobile drawer never restarts collaboration. */
export function WorkspacePanel({ children, label, open, compact, isLight, onClose, side = "left" }: {
  children: React.ReactNode; label: string; open: boolean; compact: boolean; isLight: boolean; onClose: () => void; side?: "left" | "right";
}) {
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!compact || !open) return;
    const previous = document.activeElement;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [compact, open]);
  const modal = compact && open;
  return <div className={`workspace-panel ${open ? "workspace-panel-open" : ""}`} data-side={side}>
    {modal && <button type="button" tabIndex={-1} aria-label={`Close ${label} backdrop`} onClick={onClose} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />}
    <div ref={panel} role={modal ? "dialog" : undefined} aria-modal={modal || undefined} aria-labelledby={modal ? id : undefined}
      className={`workspace-panel-content ${isLight ? "bg-[#F4F1EA] text-[#1E1F1D]" : "bg-[#171816] text-[#F1EBDD]"}`}
      onKeyDown={(event) => {
        if (!modal) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key === "Tab") {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')).filter((el) => el.getClientRects().length > 0);
          const first = controls[0]; const last = controls.at(-1);
          if (!first) event.preventDefault();
          else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      }}>
      <div className={`flex h-14 shrink-0 items-center justify-between border-b px-4 xl:hidden ${isLight ? "border-black/10" : "border-white/10"}`}>
        <h2 id={id} className="sora text-[14px] font-semibold">{label}</h2>
        <button type="button" onClick={onClose} aria-label={`Close ${label}`} className="grid h-11 w-11 place-items-center rounded-xl hover:bg-[#B86B3C]/10"><X className="h-5 w-5" /></button>
      </div>
      {children}
    </div>
  </div>;
}
