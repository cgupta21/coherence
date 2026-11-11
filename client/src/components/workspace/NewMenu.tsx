"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Code2, FileText, Plus, Presentation, StickyNote, Table2 } from "lucide-react";
import type { DocCategory } from "@/types/workspace";

export const KIND_INFO: Record<DocCategory, { label: string; hint: string; color: string }> = {
  doc: { label: "Document", hint: "Rich text, like Word", color: "#B86B3C" },
  note: { label: "Quick note", hint: "A short note", color: "#7A8B6F" },
  code: { label: "Code workspace", hint: "Code with friends — editor only", color: "#5C7A9A" },
  slides: { label: "Presentation", hint: "Slides you can edit & export", color: "#9A5C7A" },
  sheet: { label: "Spreadsheet", hint: "Formulas, formatting, Excel import/export", color: "#4F9A6B" },
};

export const KindIcon: React.FC<{ category: DocCategory; className?: string }> = ({ category, className }) => {
  const style = { color: KIND_INFO[category].color };
  if (category === "note") return <StickyNote className={className} style={style} />;
  if (category === "code") return <Code2 className={className} style={style} />;
  if (category === "slides") return <Presentation className={className} style={style} />;
  if (category === "sheet") return <Table2 className={className} style={style} />;
  return <FileText className={className} style={style} />;
};

interface Props {
  onCreate: (category: DocCategory) => void;
  isLight: boolean;
  /** "full" = wide primary button, "compact" = small header button, "icon" = square plus */
  variant?: "full" | "compact" | "icon";
}

export const NewMenu: React.FC<Props> = ({ onCreate, isLight, variant = "full" }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const trigger =
    variant === "icon" ? (
      <button
        onClick={() => setOpen((v) => !v)}
        className="h-10 w-10 rounded-xl bg-[#B86B3C] text-white grid place-items-center hover:bg-[#a75f35] transition-colors shadow-sm"
        title="New…"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus className="h-5 w-5" />
      </button>
    ) : variant === "compact" ? (
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 h-[30px] px-2.5 rounded-lg bg-[#B86B3C] text-[11.5px] font-medium text-white hover:bg-[#a75f35] transition-colors sora shadow-sm"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus className="h-3.5 w-3.5" />
        New
        <ChevronDown className="h-3 w-3 opacity-80" />
      </button>
    ) : (
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-center gap-2 h-[42px] rounded-xl bg-[#B86B3C] text-[#F1EBDD] font-semibold text-[13.5px] hover:bg-[#a75f35] transition-all shadow-[0_4px_16px_rgba(184,107,60,0.25)] sora"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus className="h-4 w-4" />
        New
        <ChevronDown className="h-3.5 w-3.5 opacity-80" />
      </button>
    );

  return (
    <div ref={ref} className="relative">
      {trigger}
      {open && (
        <div
          role="menu"
          className={`absolute z-[80] mt-2 w-[250px] rounded-xl border p-1.5 shadow-2xl ${
            variant === "icon" ? "left-12 top-0" : "left-0 right-auto"
          } ${variant === "compact" ? "right-0 left-auto" : ""} ${
            isLight
              ? "border-[rgba(0,0,0,0.1)] bg-white text-[#1E1F1D]"
              : "border-[rgba(241,235,221,0.1)] bg-[#1B1C19] text-[#F1EBDD]"
          }`}
        >
          {(Object.keys(KIND_INFO) as DocCategory[]).map((k) => (
            <button
              key={k}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onCreate(k);
              }}
              className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#B86B3C]/12"
            >
              <KindIcon category={k} className="h-4 w-4 shrink-0" />
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold sora">{KIND_INFO[k].label}</span>
                <span className={`block text-[11px] ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}>
                  {KIND_INFO[k].hint}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
