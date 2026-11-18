import { normalizeFontSize } from "../fontSize";
import { parseAddress } from "./formula";
import { parseStyle, type SheetStyle } from "./model";

export const DEFAULT_ROW_HEIGHT = 26;

/** Grow only rows containing larger fonts; offsets drive rendering, selection and scrolling. */
export function buildRowLayout(count: number, styles: Iterable<readonly [string, SheetStyle | string]>) {
  const heights: number[] = Array(count).fill(DEFAULT_ROW_HEIGHT);
  for (const [key, value] of styles) {
    const address = parseAddress(key);
    if (!address || address.row >= count) continue;
    const style = typeof value === "string" ? parseStyle(value) : value;
    const size = normalizeFontSize(style.fs);
    if (size !== null) heights[address.row] = Math.max(heights[address.row], Math.ceil(size * 1.4) + 6);
  }
  const offsets = [0];
  heights.forEach((height, row) => offsets.push(offsets[row] + height));
  const rowAt = (y: number) => {
    let low = 0, high = Math.max(0, count - 1);
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (offsets[middle + 1] <= y) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return { heights, offsets, rowAt, totalHeight: offsets[count] ?? 0 };
}
