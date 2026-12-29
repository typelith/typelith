// Output of the syntax macro: the AST is not reprinted; the source is edited by position, source map v3 is built from the edit records, and unchanged code stays as it is.
//
// An edit replaces a span [start, end) of the source with a list of "pieces": generated text (a string) or a span of the source (Span). Expanding a Span applies the edits inside it,
// so an outer replacement can quote, reorder or repeat inner expressions that were already rewritten (JSX attribute values, decorator initializers). Edits may only nest or be disjoint.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** base64 VLQ of source maps. */
function vlq(n: number): string {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = "";
  do {
    let d = v & 31;
    v >>>= 5;
    if (v > 0) d |= 32;
    out += B64.charAt(d);
  } while (v > 0);
  return out;
}

/** Inverse of VLQ: mappings → per line [output column, source, source line, source column]. */
export function decodeMappings(mappings: string): number[][][] {
  const lines: number[][][] = [];
  let src = 0;
  let ol = 0;
  let oc = 0;
  for (const line of mappings.split(";")) {
    const segs: number[][] = [];
    let col = 0;
    if (line !== "") {
      for (const seg of line.split(",")) {
        const nums: number[] = [];
        let v = 0;
        let shift = 0;
        for (let i = 0; i < seg.length; i++) {
          const d = B64.indexOf(seg.charAt(i));
          v += (d & 31) << shift;
          if (d & 32) shift += 5;
          else {
            nums.push(v & 1 ? -(v >>> 1) : v >>> 1);
            v = 0;
            shift = 0;
          }
        }
        col += nums[0] ?? Number.NaN;
        if (nums.length >= 4) {
          src += nums[1]!;
          ol += nums[2]!;
          oc += nums[3]!;
          segs.push([col, src, ol, oc]);
        }
      }
    }
    lines.push(segs);
  }
  return lines;
}

function encodeMappings(lines: readonly Segment[][]): string {
  let pl = 0;
  let pc = 0;
  return lines.map((segs) => {
    let pcol = 0;
    return segs.map((seg) => {
      const col = seg[0]!;
      if (seg.length < 3) {
        const s = vlq(col - pcol);
        pcol = col;
        return s;
      }
      const l = seg[1]!;
      const c = seg[2]!;
      const s = vlq(col - pcol) + "A" + vlq(l - pl) + vlq(c - pc);
      pcol = col;
      pl = l;
      pc = c;
      return s;
    }).join(",");
  }).join(";");
}

/** A span [start, end) of the source: as a piece it is copied as is, with the edits inside it applied. */
export class Span {
  readonly start: number;
  readonly end: number;
  constructor(start: number, end: number) {
    if (!(start <= end)) throw new Error(`Span: bad range [${start}, ${end})`);
    this.start = start;
    this.end = end;
  }
}

/** A piece: generated text, a source span, or a (nested) list of these; empty strings, undefined, null and false print nothing. */
export type Piece = string | number | Span | false | null | undefined | readonly Piece[];

/** Flattens pieces: nested arrays expanded, empty strings removed. */
export function flat(...parts: Piece[]): (string | Span)[] {
  const out: (string | Span)[] = [];
  const walk = (p: Piece): void => {
    if (Array.isArray(p)) for (const q of p as readonly Piece[]) walk(q);
    else if (p instanceof Span) out.push(p);
    else if (typeof p === "string") {
      if (p !== "") out.push(p);
    } else if (typeof p === "number") out.push(String(p));
  };
  walk(parts);
  return out;
}

const WORD = /[A-Za-z0-9_$]+/g;

/** One edit: [start, end) becomes pieces; generated text maps to anchor (null: no mapping); seq is the registration order. */
interface Edit {
  start: number;
  end: number;
  pieces: (string | Span)[];
  anchor: number | null;
  seq: number;
}

/** source map v3 (built from the edit records; sources is the input file, sourcesContent the source text). */
export interface SourceMap {
  version: number;
  file: string;
  sources: string[];
  sourcesContent: string[];
  names: string[];
  mappings: string;
}

export interface Rendered {
  code: string;
  map: SourceMap;
  /** Mappings produced for code by the later printer (type erasure) → a source map pointing back to the source. */
  through(mappings: string): SourceMap;
}

export interface RenderOptions {
  /** Source file name in map */
  source?: string;
  /** file field of map (defaults to source) */
  file?: string;
}

export class SourceEdits {
  readonly text: string;
  edits: Edit[] = [];
  readonly lineStarts: number[] = [0];
  private sorted: Edit[] | undefined;

  constructor(text: string) {
    this.text = text;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) this.lineStarts.push(i + 1);
    }
  }
  /** Replaces [start, end) with pieces; generated text maps to anchor (default start; null: unmapped, such as imports added at the file start). */
  replace(start: number, end: number, pieces: Piece, anchor: number | null = start): void {
    if (!(0 <= start && start <= end && end <= this.text.length)) throw new Error(`SourceEdits.replace: bad range [${start}, ${end})`);
    this.edits.push({ start, end, pieces: flat(pieces), anchor, seq: this.edits.length });
    this.sorted = undefined;
  }
  insert(pos: number, pieces: Piece, anchor: number | null = pos): void {
    this.replace(pos, pos, pieces, anchor);
  }
  remove(start: number, end: number): void {
    this.replace(start, end, []);
  }

  /** Source position → [line, column] (0-based, UTF-16 code units) */
  lineCol(pos: number): [number, number] {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return [lo, pos - this.lineStarts[lo]!];
  }

  /**
   * Produces the output and the source map. source: source file name in map; file: file field of map.
   * Copied source gets a mapping segment at the start of every word and line; generated text maps its start to the edit's anchor.
   */
  render(options?: RenderOptions): Rendered {
    const source = options?.source;
    const file = options?.file;
    let sorted = this.sorted;
    if (sorted === undefined) {
      // Ascending start; at the same start, insertions (zero width, in registration order) come first, then longer edits first (outer before inner); for the same range the later one is outer.
      sorted = [...this.edits].sort((a, b) => a.start - b.start || (a.end === a.start ? 0 : 1) - (b.end === b.start ? 0 : 1) || b.end - a.end || (a.end === a.start ? a.seq - b.seq : b.seq - a.seq));
      this.sorted = sorted;
    }
    const out = new Output(this);
    this.emitRange(sorted, 0, this.text.length, out, null, 0);
    const code = out.code();
    const mapOf = (mappings: string): SourceMap => ({
      version: 3,
      file: file ?? source ?? "",
      sources: [source ?? ""],
      sourcesContent: [this.text],
      names: [],
      mappings,
    });
    return { code, map: mapOf(out.mappings()), through: (mappings) => mapOf(out.through(code, mappings)) };
  }

  /**
   * Outputs source [start, end) with its edits applied. owner: the edit being expanded (null at top level). Edits with the same range as owner are taken only if registered before it
   * (the later one wraps), and zero-width insertions only if strictly inside the range (boundary ones belong outside), to avoid duplicates. Pieces may refer to source outside the edit.
   */
  private emitRange(sorted: Edit[], start: number, end: number, out: Output, owner: Edit | null, depth: number): void {
    let cursor = start;
    for (const edit of sorted) {
      if (edit.start > end) break;
      if (edit === owner || edit.start < cursor) continue;
      const zero = edit.start === edit.end;
      if (owner !== null) {
        if (zero && (edit.start === start || edit.start === end)) continue;
        if (edit.start === owner.start && edit.end === owner.end && edit.seq > owner.seq) continue;
      }
      if (edit.end > end) {
        if (edit.start === start && edit.end >= end && !zero) continue; // an outer edit that contains this range
        if (edit.start < end) throw new Error(`SourceEdits: edit [${edit.start}, ${edit.end}) straddles the span [${start}, ${end})`);
        continue;
      }
      out.copy(cursor, edit.start);
      for (const piece of edit.pieces) {
        if (piece instanceof Span) {
          // A piece may refer to source outside the edit range (a parameter default expands where the component body reads it); a cycle is an error.
          if (depth > 256) throw new Error(`SourceEdits: spans nest too deeply (a cycle through [${piece.start}, ${piece.end}))`);
          this.emitRange(sorted, piece.start, piece.end, out, edit, depth + 1);
        } else out.generated(piece, edit.anchor);
      }
      cursor = edit.end;
    }
    out.copy(cursor, end);
  }
}

/** A mapping segment: [output column, source line, source column], or only an output column (no mapping from here). */
type Segment = number[];

class Output {
  private readonly src: SourceEdits;
  private readonly parts: string[] = [];
  private line = 0;
  private col = 0;
  /** Segments of each output line */
  private readonly lines: Segment[][] = [[]];
  /** Origin of each output run (ascending output offset): copied source maps character by character, generated text maps as a whole to the anchor (null: unmapped) */
  private readonly runs: { at: number; pos: number | null; copied: boolean }[] = [];
  private length = 0;

  constructor(edits: SourceEdits) {
    this.src = edits;
  }
  private current(): Segment[] {
    return this.lines[this.line]!;
  }
  private segment(srcPos: number): void {
    const [l, c] = this.src.lineCol(srcPos);
    const segs = this.current();
    const last = segs[segs.length - 1];
    if (last !== undefined && last[0] === this.col) {
      // the same output column: the later position wins (a bare [col] becomes a full segment; no writes past the end)
      segs[segs.length - 1] = [this.col, l, c];
      return;
    }
    segs.push([this.col, l, c]);
  }
  private advance(text: string): void {
    this.parts.push(text);
    this.length += text.length;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 10 || (ch === 13 && text.charCodeAt(i + 1) !== 10)) {
        this.line++;
        this.col = 0;
        this.lines.push([]);
      } else this.col++;
    }
  }
  copy(start: number, end: number): void {
    if (end <= start) return;
    this.runs.push({ at: this.length, pos: start, copied: true });
    const text = this.src.text.slice(start, end);
    // One mapping at each word and line start
    let pos = 0;
    const marks = new Set<number>([0]);
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if ((ch === 10 || ch === 13) && i + 1 < text.length && text.charCodeAt(i + 1) !== 10) marks.add(i + 1);
    }
    WORD.lastIndex = 0;
    for (let m = WORD.exec(text); m !== null; m = WORD.exec(text)) marks.add(m.index);
    const sorted = [...marks].sort((a, b) => a - b);
    for (const mark of sorted) {
      if (mark > pos) this.advance(text.slice(pos, mark));
      pos = mark;
      if (mark < text.length) {
        const ch = text.charCodeAt(mark);
        if (ch !== 10 && ch !== 13) this.segment(start + mark);
      }
    }
    if (pos < text.length) this.advance(text.slice(pos));
  }
  generated(text: string, anchor: number | null): void {
    if (text === "") return;
    this.runs.push({ at: this.length, pos: anchor, copied: false });
    if (anchor !== null) this.segment(anchor);
    else this.unmapped();
    this.advance(text);
  }
  /** Generated text is unmapped: the previous segment ends here (if mapped text precedes on the line, add a segment with only an output column) */
  private unmapped(): void {
    const segs = this.current();
    if (segs.length > 0 && segs[segs.length - 1]![0] !== this.col) segs.push([this.col]);
    else if (segs.length > 0) segs.pop();
  }
  code(): string {
    return this.parts.join("");
  }
  mappings(): string {
    return encodeMappings(this.lines);
  }
  /** Replaces each segment of the second step with the origin of the output it lies in; in unmapped text the mapping ends there. */
  through(code: string, mappings: string): string {
    const starts = [0];
    for (const m of code.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) starts.push(m.index + m[0].length); // the printer counts ECMAScript lines
    return encodeMappings(decodeMappings(mappings).map((line) => {
      const out: Segment[] = [];
      for (const [col, , l, c] of line) {
        const at = starts[l!]! + c!;
        let lo = 0;
        let hi = this.runs.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (this.runs[mid]!.at <= at) lo = mid;
          else hi = mid - 1;
        }
        const run = this.runs[lo];
        if (run === undefined || run.pos === null) {
          if (out.length > 0 && out[out.length - 1]!.length > 1) out.push([col!]);
          continue;
        }
        out.push([col!, ...this.src.lineCol(run.copied ? run.pos + at - run.at : run.pos)]);
      }
      return out;
    }));
  }
}
