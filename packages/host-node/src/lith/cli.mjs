// lith:cli for the Node host: the same five exports as the AOT module (packages/std/src/lith/cli.ts). Node already ships parseArgs,
// styleText, inspect and isDeepStrictEqual; stringWidth has no public Node API, so it mirrors the std implementation.
import { stripVTControlCharacters } from "node:util";
export { inspect, isDeepStrictEqual, parseArgs, styleText } from "node:util";

// Terminal cells. A variation selector or a combining mark does not add a cell (same ranges as std/src/lith/cli.ts).
export function stringWidth(input) {
  const s = stripVTControlCharacters(input);
  let width = 0;
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i);
    if (cp > 65535) i++;
    if (cp >= 0x200b && cp <= 0x200f) continue;
    if (cp < 32 || (cp >= 127 && cp < 160) || (cp >= 0x300 && /^[\p{Mn}\p{Me}]/u.test(String.fromCodePoint(cp)))) continue;
    const wide = cp >= 0x1100 && (cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff01 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd));
    width += wide ? 2 : 1;
  }
  return width;
}
