import React, { useState } from "react";

/** Keep partial numbers while typing; apply a bounded width on Enter or blur. */
export function MediaWidthInput({ value, min, max, label, onCommit, className, disabled, allowAuto = false }: {
  value: number | null;
  min: number;
  max: number;
  label: string;
  onCommit: (value: number | null) => void;
  className?: string;
  disabled?: boolean;
  allowAuto?: boolean;
}) {
  const text = value === null ? "" : String(Math.round(value));
  const [draft, setDraft] = useState({ source: value, text });
  const commit = (input: string) => {
    if (disabled) return;
    const number = Number(input);
    const width = !input && allowAuto ? null : input && Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : value;
    setDraft({ source: width, text: width === null ? "" : String(width) });
    onCommit(width);
  };
  return (
    <input type="number" min={min} max={max} step={10} placeholder="Auto" aria-label={label}
      className={className} disabled={disabled} value={draft.source === value ? draft.text : text}
      onChange={(event) => setDraft({ source: value, text: event.target.value })}
      onBlur={(event) => commit(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(event.currentTarget.value); }
        if (event.key === "Escape") { event.preventDefault(); setDraft({ source: value, text }); }
      }} />
  );
}
