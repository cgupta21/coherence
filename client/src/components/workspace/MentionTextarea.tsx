"use client";
import React, { useRef, useState } from "react";
import type { ChatMember } from "@/lib/api";

export function MentionTextarea({ value, onChange, members, disabled, label, onSubmit, autoFocus, submitOnEnter, placement = "below", rows = 3,
  placeholder = "Type a message… (@ to mention)", className, onBlur, onFocus }: {
  value: string; onChange: (value: string) => void; members: ChatMember[]; disabled?: boolean; label: string; onSubmit?: () => void; autoFocus?: boolean;
  submitOnEnter?: boolean; placement?: "above" | "below"; rows?: number; placeholder?: string; className?: string; onBlur?: () => void; onFocus?: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0), [choice, setChoice] = useState(0), [dismissed, setDismissed] = useState(false);
  const match = value.slice(0, caret).match(/(?:^|\s)@([a-z0-9_]*)$/i);
  const query = match?.[1].toLowerCase();
  const options = !disabled && !dismissed && query !== undefined ? members.filter((member) => member.username.includes(query) || member.name.toLowerCase().includes(query)).slice(0, 8) : [];
  const choose = (member: ChatMember) => {
    const from = caret - (query?.length ?? 0) - 1;
    const inserted = `@${member.username} `;
    onChange(value.slice(0, from) + inserted + value.slice(caret));
    setCaret(from + inserted.length); setDismissed(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(from + inserted.length, from + inserted.length); });
  };
  return <div className="flex w-full min-w-0 flex-col">
    <textarea ref={input} aria-label={label} value={value} disabled={disabled} maxLength={2000} rows={rows} autoFocus={autoFocus}
      placeholder={placeholder} onBlur={onBlur} onFocus={onFocus}
      className={className ?? "block w-full resize-y rounded-lg border border-current/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-[#B86B3C] disabled:opacity-50 select-text"}
      onChange={(event) => { onChange(event.target.value); setCaret(event.target.selectionStart); setChoice(0); setDismissed(false); }}
      onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (options.length && (["ArrowDown", "ArrowUp", "Escape"].includes(event.key) || event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey)) {
          event.preventDefault();
          if (event.key === "Escape") setDismissed(true);
          else if (event.key === "Enter") choose(options[choice % options.length]);
          else setChoice((choice + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || submitOnEnter && !event.shiftKey)) { event.preventDefault(); onSubmit?.(); }
      }} />
    {!!options.length && <div role="listbox" aria-label="Mention members" className={`${placement === "above" ? "order-first mb-1" : "mt-1"} max-h-40 w-full overflow-y-auto overflow-x-hidden rounded-lg border border-[#B86B3C]/40 bg-[#20211E] p-1 text-[#F1EBDD] shadow-lg`}>
      {options.map((member, i) => <button type="button" role="option" aria-selected={choice % options.length === i} key={member.userId}
        onMouseDown={(event) => event.preventDefault()} onClick={() => choose(member)}
        className={`block min-w-0 w-full rounded px-2 py-1.5 text-left text-sm ${choice % options.length === i ? "bg-[#B86B3C]/30" : "hover:bg-white/10"}`}>
        <span className="block break-words font-medium">{member.name}</span><span className="block break-all text-xs opacity-70">@{member.username}</span>
      </button>)}
    </div>}
  </div>;
}
