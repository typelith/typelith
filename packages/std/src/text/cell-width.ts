import { str } from "lith:internal:core";
import { CELL_RUNS } from "./cell-width.gen.js";

function runStart(run: number): number {
  let c = 0;
  for (let i = run * 5; i < run * 5 + 4; i++) {
    const digit = str.code(CELL_RUNS, i);
    c = c * 36 + digit - (digit < 58 ? 48 : 87);
  }
  return c;
}

function cells(cp: number): number {
  let low = 0;
  let high = str.len(CELL_RUNS) / 5;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (runStart(mid) <= cp) low = mid;
    else high = mid;
  }
  return str.code(CELL_RUNS, low * 5 + 4) - 48;
}

/** The terminal cells that `s` takes, as util.inspect counts them. */
export function __cellWidth(s: string): number {
  const n = str.len(s);
  let width = 0;
  for (let i = 0; i < n; i++) {
    let c = str.code(s, i);
    if (c < 127) {
      if (c >= 32) width++;
      continue;
    }
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < n) {
      const d = str.code(s, i + 1);
      if (d >= 0xdc00 && d < 0xe000) {
        c = (c - 0xd800) * 1024 + d - 0xdc00 + 0x10000;
        i++;
      }
    }
    width += cells(c);
  }
  return width;
}
