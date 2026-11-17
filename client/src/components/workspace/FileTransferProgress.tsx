"use client";

import React, { useCallback, useRef, useState } from "react";
import type { MediaProgress } from "@/lib/media";

type Transfer = { id: number; label: string; value?: number };

/** Shared status for uploads, file reading and imports. Percentages come from transferred bytes. */
export function useFileTransfers() {
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const nextId = useRef(0);
  const startTransfer = useCallback((label: string) => {
    const id = ++nextId.current;
    setTransfers((items) => [...items, { id, label }]);
    const update = (label: string, value?: number) => {
      setTransfers((items) => items.map((item) => item.id === id ? { id, label, value } : item));
    };
    return {
      update,
      upload: (progress: MediaProgress) => {
        if (progress.phase === "processing") update(`Processing ${label}…`);
        else if (progress.phase === "complete") update(`Finishing ${label}…`);
        else update(`Uploading ${label}…`, progress.total ? Math.min(99, Math.round(progress.loaded / progress.total * 100)) : undefined);
      },
      finish: () => setTransfers((items) => items.filter((item) => item.id !== id)),
    };
  }, []);
  return { transfers, startTransfer };
}

export function FileTransferProgress({ transfers, isLight }: { transfers: Transfer[]; isLight: boolean }) {
  if (!transfers.length) return null;
  return (
    <div className={`shrink-0 border-b px-3 py-2 space-y-2 ${isLight ? "bg-[#F4F1EA] border-black/10 text-[#4A473F]" : "bg-[#141513] border-white/10 text-[#D6D0C3]"}`}>
      {transfers.map(({ id, label, value }) => (
        <div key={id}>
          <div className="flex items-center gap-3 text-[11px] mb-1">
            <span className="min-w-0 flex-1 truncate" role="status" title={label}>{label}</span>
            {value !== undefined && <span className="shrink-0 tabular-nums">{value}%</span>}
          </div>
          <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
            className={`h-1.5 rounded-full overflow-hidden ${isLight ? "bg-black/10" : "bg-white/10"}`}>
            <div className={value === undefined ? "coh-transfer-indeterminate h-full rounded-full bg-[#B86B3C]" : "h-full rounded-full bg-[#B86B3C] transition-[width] duration-150"}
              style={value === undefined ? undefined : { width: `${value}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
