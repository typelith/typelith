import { arr, str } from "lith:internal:core";
import { objectExtGet } from "lith:internal:runtime";
import type { __StrBuf } from "./util.js";

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

// GetSubstitution reads captures from the current result.
export function substitute(out: __StrBuf, s: string, match: (string | undefined)[] | null, pos: number, end: number, rep: string): void {
  const len = str.len(s);
  const rlen = str.len(rep);
  const m = match === null ? 0 : arr.len(match) - 1;
  let lit = 0;
  let k = 0;
  while (k < rlen) {
    const c = str.code(rep, k);
    if (c !== 36 || k + 1 >= rlen) {
      k++;
      continue;
    }
    out.range(rep, lit, k);
    const d = str.code(rep, k + 1);
    if (d === 36) {
      out.put(36);
      k += 2;
    } else if (d === 38) {
      out.range(s, pos, end);
      k += 2;
    } else if (d === 96) {
      out.range(s, 0, pos);
      k += 2;
    } else if (d === 39) {
      out.range(s, end < len ? end : len, len);
      k += 2;
    } else if (match !== null && isDigit(d)) {
      let digits = k + 2 < rlen && isDigit(str.code(rep, k + 2)) ? 2 : 1;
      let index = digits === 2 ? (d - 48) * 10 + (str.code(rep, k + 2) - 48) : d - 48;
      if (index > m && digits === 2) {
        digits = 1;
        index = d - 48;
      }
      if (index >= 1 && index <= m) {
        const value = arr.get(match, index);
        if (value !== undefined) out.puts(value as string);
      } else {
        out.range(rep, k, k + 1 + digits);
      }
      k += 1 + digits;
    } else if (match !== null && d === 60) {
      const groups = objectExtGet(match, "groups");
      let gt = -1;
      if (groups !== undefined) {
        for (let j = k + 2; j < rlen; j++) {
          if (str.code(rep, j) === 62) {
            gt = j;
            break;
          }
        }
      }
      if (gt < 0) {
        out.put(36);
        out.put(60);
        k += 2;
        lit = k;
        continue;
      }
      const name = str.slice(rep, k + 2, gt);
      const value = objectExtGet(groups, name);
      if (value !== undefined) out.puts(value as string);
      k = gt + 1;
    } else {
      out.put(36);
      k++;
    }
    lit = k;
  }
  out.range(rep, lit, rlen);
}
