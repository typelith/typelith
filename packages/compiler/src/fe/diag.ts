import type { TirVerifyDiag } from "../hir/verify/verify.ts";
import type { WorkSeg } from "../hir/tree/segment.ts";
import { compareLex as compareStrings } from "../hir/ids.ts";
import { TSS0011, TSS0013, TSS0014, TSS0015, TSS0016, TSS0017, TSS0018, TSS0019, TSS0020 } from "../hir/verify/verify-common.ts";
// @typelith/compiler/fe diagnostic code constants, UTF-8 line/column mapping and deterministic sorting (no host dependency, no mutable global state)

import type { FrontendDiag, RawDiag } from "./base.ts";

export type { FrontendDiag, RawDiag } from "./base.ts";

// ---- Front-end and macro diagnostic code constants (no TS enum; `as const` plus union types) ----

/** tsconfig lib visibility violation */
export const TSS0005 = "TSS0005" as const;
/** Import of an internal standard library module (visibility violation) */
export const TSS1038 = "TSS1038" as const;
/** Invalid pattern or flags of a constant regex (when t5 compiles it with the std regex compiler; the checker subset rule of the same name reports the same programs first) */
export const TSS1037 = "TSS1037" as const;
/** A user class extends a class of a native application module (`lith:native:<name>`): native objects are not SlotObject, so a subclass instance entering a native method would corrupt memory. */
export const TSS1085 = "TSS1085" as const;
/** Worker target is not in the assembled entry table */
export const TSS1088 = "TSS1088" as const;
/** The imported code is JavaScript only (the package ships no TypeScript source) */
export const TSS1089 = "TSS1089" as const;
/** Diagnostic codes of macros and tv-verify-tir (TSS0011, TSS0013–TSS0018) are defined only in hir/verify/verify-common.ts (hir does not import fe) */
export { TSS0011, TSS0013, TSS0014, TSS0015, TSS0016, TSS0017, TSS0018, TSS0019, TSS0020 };

export const FRONTEND_DIAG_CODES = {
  TSS0005,
  TSS1038,
  TSS1037,
  TSS1085,
  TSS1088,
  TSS1089,
  TSS0011,
  TSS0013,
  TSS0014,
  TSS0015,
  TSS0016,
  TSS0017,
  TSS0018,
  TSS0019,
  TSS0020,
} as const;

// ---- UTF-8 line start table and binary-search line/column mapping ----

/** The bytes of the line terminator at `i`, 0 if there is none: LF, CRLF, CR, U+2028, U+2029 (what ends a line in TypeScript). */
function lineBreakLength(bytes: Uint8Array, i: number): number {
  const b = bytes[i];
  if (b === 0x0a) return 1;
  if (b === 0x0d) return bytes[i + 1] === 0x0a ? 2 : 1;
  return b === 0xe2 && bytes[i + 1] === 0x80 && (bytes[i + 2] === 0xa8 || bytes[i + 2] === 0xa9) ? 3 : 0;
}

/** Scans the raw UTF-8 bytes and builds the table of line start byte offsets (line 1 starts at 0). */
export function computeLineStartsUtf8(utf8Bytes: Uint8Array): Uint32Array {
  const starts = [0];
  for (let i = 0; i < utf8Bytes.byteLength;) {
    const br = lineBreakLength(utf8Bytes, i);
    i += br === 0 ? 1 : br;
    if (br !== 0) starts.push(i);
  }
  return Uint32Array.from(starts);
}

function utf8SeqLength(leadByte: number): number {
  if (leadByte < 0x80) return 1;
  if ((leadByte & 0xe0) === 0xc0) return 2;
  if ((leadByte & 0xf0) === 0xe0) return 3;
  if ((leadByte & 0xf8) === 0xf0) return 4;
  return 1;
}

function locateLine(
  lineStarts: Uint32Array,
  maxOffset: number,
  utf8Offset: number,
): { line: number; lineStart: number; clamped: number } {
  const clamped = utf8Offset <= 0 ? 0 : utf8Offset > maxOffset ? maxOffset : utf8Offset | 0;
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lineStarts[mid]! <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { line: lo + 1, lineStart: lineStarts[lo]!, clamped };
}

/**
 * Maps a UTF-8 byte offset to a 1-based line and 1-based column:
 * - with `utf8Bytes`, the column counts **Unicode code points**: ASCII (1B), CJK (3B) and emoji (4B) take 1 column each;
 *   an offset inside a multi-byte sequence stays at that code point's column; offsets outside [0, byteLength] are clamped.
 * - without `utf8Bytes` (only the segment's `lineStarts` cold section), falls back to the 1-based UTF-8 byte column `(clampedOffset - lineStart) + 1`.
 */
export function utf8OffsetToLineCol(
  lineStarts: Uint32Array,
  utf8Bytes: Uint8Array | undefined,
  utf8Offset: number,
): { line: number; col: number } {
  if (lineStarts.length === 0) {
    return { line: 1, col: 1 };
  }
  const maxOffset = utf8Bytes !== undefined ? utf8Bytes.byteLength : 0x7fffffff;
  const { line, lineStart, clamped } = locateLine(lineStarts, maxOffset, utf8Offset);

  if (utf8Bytes === undefined) {
    return { line, col: clamped - lineStart + 1 };
  }

  let col = 1;
  let p = lineStart;
  while (p < clamped) {
    const step = utf8SeqLength(utf8Bytes[p]!);
    if (p + step > clamped) {
      break;
    }
    p += step;
    col++;
  }
  return { line, col };
}

/**
 * Maps a UTF-8 byte offset to a 1-based line and a 1-based column in **UTF-16 code units** (TypeScript / V8 / Node stack frames and DWARF `!DILocation`):
 * - with `utf8Bytes`: ASCII / BMP (including 3B CJK) take 1 unit, non-BMP (4B UTF-8, e.g. emoji surrogate pairs) take 2;
 *   an offset inside a multi-byte sequence stays at the start column of that character.
 * - without `utf8Bytes`, falls back to the 1-based UTF-8 byte column `(clampedOffset - lineStart) + 1`.
 */
export function utf8OffsetToUtf16LineCol(
  lineStarts: Uint32Array,
  utf8Bytes: Uint8Array | undefined,
  utf8Offset: number,
): { line: number; col: number } {
  if (lineStarts.length === 0) {
    return { line: 1, col: 1 };
  }
  const maxOffset = utf8Bytes !== undefined ? utf8Bytes.byteLength : 0x7fffffff;
  const { line, lineStart, clamped } = locateLine(lineStarts, maxOffset, utf8Offset);

  if (utf8Bytes === undefined) {
    return { line, col: clamped - lineStart + 1 };
  }

  let col = 1;
  let p = lineStart;
  while (p < clamped) {
    const step = utf8SeqLength(utf8Bytes[p]!);
    if (p + step > clamped) {
      break;
    }
    p += step;
    col += step === 4 ? 2 : 1;
  }
  return { line, col };
}

// ---- Raw diagnostic location, deterministic sorting and deduplication ----

export function resolveRawDiag(raw: RawDiag, origLineStarts?: Uint32Array, origBytes?: Uint8Array): FrontendDiag {
  const lineStarts = origLineStarts ?? (origBytes !== undefined ? computeLineStartsUtf8(origBytes) : undefined);
  const loc =
    lineStarts !== undefined
      ? utf8OffsetToLineCol(lineStarts, origBytes, raw.utf8Pos)
      : { line: 1, col: (raw.utf8Pos <= 0 ? 0 : raw.utf8Pos | 0) + 1 };

  return {
    code: raw.code,
    message: raw.message,
    file: raw.file,
    utf8Pos: raw.utf8Pos,
    utf8End: raw.utf8End,
    ...(raw.severity !== undefined ? { severity: raw.severity } : {}),
    line: loc.line,
    col: loc.col,
  };
}


function compareFrontendDiag(a: FrontendDiag, b: FrontendDiag): number {
  const byFile = compareStrings(a.file, b.file);
  if (byFile !== 0) return byFile;
  if (a.line !== b.line) return a.line - b.line;
  if (a.col !== b.col) return a.col - b.col;
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  const byMsg = compareStrings(a.message, b.message);
  if (byMsg !== 0) return byMsg;
  if (a.utf8Pos !== b.utf8Pos) return a.utf8Pos - b.utf8Pos;
  return a.utf8End - b.utf8End;
}

/**
 * Stable deterministic sort by `(file, line, col, code, message)`; identical diagnostics at one position are deduplicated.
 */
export function sortDiagnostics(diags: readonly FrontendDiag[]): FrontendDiag[] {
  if (diags.length === 0) return [];
  const sorted = diags.slice().sort(compareFrontendDiag);
  const out: FrontendDiag[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const prev = out[out.length - 1];
    if (
      prev !== undefined &&
      prev.file === cur.file &&
      prev.line === cur.line &&
      prev.col === cur.col &&
      prev.code === cur.code &&
      prev.message === cur.message
    ) {
      continue;
    }
    out.push(cur);
  }
  return out;
}

export function verifyDiagsToRaw(diags: readonly TirVerifyDiag[], file: string, work: WorkSeg): RawDiag[] {
  const out: RawDiag[] = [];
  for (let i = 0; i < diags.length; i++) {
    const d = diags[i]!;
    const fallbackPos =
      d.pos > 0
        ? d.pos
        : (d.nodeId as number) > 0
          ? work.posOf(d.nodeId)
          : (d.origin as number) > 0
            ? work.posOf(d.origin)
            : 0;
    const utf8Pos = fallbackPos >= 0 ? fallbackPos : 0;
    out.push({ code: d.code, message: d.message, file, utf8Pos, utf8End: utf8Pos });
  }
  return out;
}
