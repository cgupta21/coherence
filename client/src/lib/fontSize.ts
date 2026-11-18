export const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72, 96] as const;
export const RICH_FONT_SIZE = 16;
export const SHEET_FONT_SIZE = 13;
export const CODE_FONT_SIZE = 13;

/** Sizes are stored in CSS pixels; document and spreadsheet exports convert to points. */
export function normalizeFontSize(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 8 && value <= 96
    ? Math.round(value * 100) / 100
    : null;
}

export function parseCssFontSize(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*(px|pt)$/i.exec(value.trim());
  return match ? normalizeFontSize(Number(match[1]) * (match[2].toLowerCase() === "pt" ? 4 / 3 : 1)) : null;
}

export function stepFontSize(value: number, direction: 1 | -1): number {
  return direction === 1
    ? FONT_SIZES.find((size) => size > value) ?? FONT_SIZES[FONT_SIZES.length - 1]
    : [...FONT_SIZES].reverse().find((size) => size < value) ?? FONT_SIZES[0];
}
