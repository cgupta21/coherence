"use client";

import { FONT_SIZES, stepFontSize } from "@/lib/fontSize";

interface Props {
  value: number | null;
  defaultValue: number;
  onChange: (size: number | null) => void;
  isLight: boolean;
  disabled?: boolean;
  allowReset?: boolean;
}

/** Buttons preserve editor selections; choosing a size applies to the current selection. */
export function FontSizeControl({ value, defaultValue, onChange, isLight, disabled, allowReset = true }: Props) {
  const current = value ?? defaultValue;
  const sizes = value !== null && !FONT_SIZES.some((size) => size === value)
    ? [...FONT_SIZES, value].sort((a, b) => a - b)
    : FONT_SIZES;
  const button = `grid h-7 w-7 shrink-0 place-items-center rounded text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B86B3C] disabled:opacity-40 disabled:cursor-not-allowed ${
    isLight ? "text-[#4A473F] hover:bg-black/10" : "text-[#98958A] hover:bg-[rgba(241,235,221,0.07)]"
  }`;
  return (
    <div role="group" aria-label="Text size" className="flex shrink-0 items-center gap-0.5">
      <button type="button" aria-label="Decrease font size" title="Decrease font size" disabled={disabled || current <= 8}
        onMouseDown={(event) => event.preventDefault()} onClick={() => onChange(stepFontSize(current, -1))} className={button}>
        <span aria-hidden="true">A<span className="text-[10px]">−</span></span>
      </button>
      <select aria-label="Font size" title="Font size (px)" disabled={disabled} value={value ?? ""}
        onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))}
        className={`h-7 w-[72px] rounded-md border px-1.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[#B86B3C] disabled:opacity-40 ${
          isLight ? "border-black/10 bg-white text-[#1E1F1D]" : "border-[rgba(241,235,221,0.1)] bg-[#101110] text-[#F1EBDD]"
        }`}>
        {allowReset && <option value="">Default</option>}
        {sizes.map((size) => <option key={size} value={size}>{size}</option>)}
      </select>
      <button type="button" aria-label="Increase font size" title="Increase font size" disabled={disabled || current >= 96}
        onMouseDown={(event) => event.preventDefault()} onClick={() => onChange(stepFontSize(current, 1))} className={button}>
        <span aria-hidden="true">A<span className="text-[10px]">+</span></span>
      </button>
    </div>
  );
}
