"use client";
import { useCallback, useEffect, useState } from "react";
import { readinessMessage, warmServer, type ReadinessState } from "@/lib/readiness";

export function AuthConnection() {
  const [state, setState] = useState<ReadinessState | "checking">("checking");
  useEffect(() => { let active = true; void warmServer().then(r => { if (active) setState(r.state); }); return () => { active = false; }; }, []);
  const retry = useCallback(async () => { setState("checking"); setState((await warmServer({ force: true })).state); }, []);
  return <div className="mb-5 rounded-xl border border-white/10 bg-[#131413] p-3 text-[13px] leading-relaxed text-[#D8C7A5]">
    <p role="status" aria-live="polite" aria-atomic="true">{readinessMessage(state)}</p>
    {state !== "ready" && <button type="button" disabled={state === "checking"} onClick={() => void retry()} className="mt-1 min-h-11 underline underline-offset-4 disabled:opacity-60">{state === "checking" ? "Checking connection…" : "Retry connection"}</button>}
  </div>;
}
