"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, MessageSquare, X } from "lucide-react";

interface DialogOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
}
interface PromptOptions extends DialogOptions {
  inputLabel: string;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
  allowEmpty?: boolean;
  inputType?: "text" | "url";
}
interface Request extends PromptOptions {
  kind: "confirm" | "prompt" | "message";
  resolve: (value: boolean | string | null) => void;
}

/** App-styled replacements for browser dialogs, with cancellation on unmount. */
export function useAppDialog(isLight: boolean) {
  const [request, setRequest] = useState<Request | null>(null);
  const current = useRef<Request | null>(null);
  const open = useCallback((next: Request) => {
    current.current?.resolve(null);
    current.current = next;
    setRequest(next);
  }, []);
  const finish = useCallback((result: boolean | string | null) => {
    current.current?.resolve(result);
    current.current = null;
    setRequest(null);
  }, []);
  useEffect(() => () => { current.current?.resolve(null); }, []);

  const confirmDialog = useCallback((options: DialogOptions) => new Promise<boolean>((resolve) => {
    open({ ...options, inputLabel: "", kind: "confirm", resolve: (value) => resolve(value === true) });
  }), [open]);
  const promptDialog = useCallback((options: PromptOptions) => new Promise<string | null>((resolve) => {
    open({ ...options, kind: "prompt", resolve: (value) => resolve(typeof value === "string" ? value : null) });
  }), [open]);
  const showMessage = useCallback((options: DialogOptions) => new Promise<void>((resolve) => {
    open({ ...options, inputLabel: "", kind: "message", resolve: () => resolve() });
  }), [open]);

  return {
    confirmDialog, promptDialog, showMessage,
    dialog: request ? <AppDialog key={request.title} request={request} isLight={isLight} onFinish={finish} /> : null,
  };
}

function AppDialog({ request, isLight, onFinish }: {
  request: Request;
  isLight: boolean;
  onFinish: (value: boolean | string | null) => void;
}) {
  const [value, setValue] = useState(request.defaultValue ?? "");
  const panel = useRef<HTMLElement>(null);
  const id = useId();
  const isPrompt = request.kind === "prompt";
  const isMessage = request.kind === "message";
  useEffect(() => {
    const previous = document.activeElement;
    const initial = panel.current?.querySelector<HTMLElement>("input")
      ?? panel.current?.querySelector<HTMLElement>("[data-cancel]")
      ?? panel.current?.querySelector<HTMLElement>("button");
    initial?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  return createPortal(
    <div className="fixed inset-0 z-[120] grid place-items-center bg-black/60 backdrop-blur-sm p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) onFinish(null); }}
      onClick={(event) => event.stopPropagation()}>
      <section ref={panel} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
        className={`w-full max-w-[440px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border p-6 shadow-2xl ${
          isLight ? "bg-[#FAF8F5] text-[#1E1F1D] border-black/10" : "bg-[#171816] text-[#F1EBDD] border-[rgba(241,235,221,0.1)]"
        }`}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onFinish(null); }
          if (event.key === "Tab") {
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"));
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        <div className="flex items-start justify-between mb-5">
          <div className={`h-11 w-11 grid place-items-center rounded-xl ${request.danger ? "bg-red-500/10 text-red-500" : "bg-[#B86B3C]/15 text-[#B86B3C]"}`}>
            {request.danger ? <AlertTriangle className="h-5 w-5" /> : <MessageSquare className="h-5 w-5" />}
          </div>
          <button type="button" aria-label="Close dialog" onClick={() => onFinish(null)} className={`rounded-lg p-1.5 hover:bg-[#B86B3C]/10 ${muted}`}><X className="h-4 w-4" /></button>
        </div>
        <h2 id={`${id}-title`} className="sora text-[20px] font-semibold mb-2">{request.title}</h2>
        <p id={`${id}-description`} className={`text-[13px] leading-relaxed whitespace-pre-line ${muted}`}>{request.description}</p>
        <form className="mt-5" onSubmit={(event) => { event.preventDefault(); onFinish(isPrompt ? value.trim() : true); }}>
          {isPrompt && <>
            <label htmlFor={`${id}-input`} className="block text-[13px] font-medium mb-2">{request.inputLabel}</label>
            <input id={`${id}-input`} type={request.inputType ?? "text"} value={value} onChange={(event) => setValue(event.target.value)}
              required={!request.allowEmpty} maxLength={request.maxLength} placeholder={request.placeholder}
              className={`w-full h-11 rounded-xl border px-3 text-[14px] outline-none focus:border-[#B86B3C] focus:ring-2 focus:ring-[#B86B3C]/20 ${
                isLight ? "border-black/12 bg-white" : "border-[rgba(241,235,221,0.12)] bg-[#101110]"
              }`} />
          </>}
          <div className="flex justify-end gap-2.5 mt-6">
            {!isMessage && <button data-cancel type="button" onClick={() => onFinish(null)}
              className={`h-10 rounded-xl border px-4 text-[13px] font-medium hover:bg-[#B86B3C]/5 ${isLight ? "border-black/10" : "border-[rgba(241,235,221,0.1)]"}`}>Cancel</button>}
            <button type="submit" disabled={isPrompt && !request.allowEmpty && !value.trim()}
              className={`h-10 rounded-xl px-4 text-[13px] font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed ${request.danger ? "bg-red-600 hover:bg-red-700" : "bg-[#B86B3C] hover:bg-[#a75f35]"}`}>
              {request.confirmLabel ?? (isMessage ? "OK" : isPrompt ? "Save" : "Continue")}
            </button>
          </div>
        </form>
      </section>
    </div>, document.body
  );
}
