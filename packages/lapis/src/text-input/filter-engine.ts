// TS execution of the filter rules: the Web host applies them on beforeinput, the in-memory test host in type().
// Matches FilterSet::apply in crates/lapis-edit/src/filter.rs rule by rule; native hosts do not use this (the rules are sent to EditCore and run synchronously).
import { parseCharset } from './filters.js';
import type { Charset, InputFilter } from './filters.js';

function foldFullwidth(c: number): number {
  if (c >= 0xff10 && c <= 0xff19) return c - 0xff10 + 0x30;
  if (c === 0xff0e) return 0x2e;
  if (c === 0xff0c) return 0x2c;
  if (c === 0xff0d) return 0x2d;
  if (c === 0xff0b) return 0x2b;
  return c;
}
function isDigit(c: number): boolean { return c >= 0x30 && c <= 0x39; }
function allows(cs: Charset, c: number): boolean {
  switch (cs.named) {
    case 'digits': return isDigit(c);
    case 'decimal': return isDigit(c) || c === 0x2e || c === 0x2c || c === 0x2d;
    case 'hex': return isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
    case 'ascii': return c >= 0x20 && c <= 0x7e;
  }
  let hit = false;
  for (let i = 0; i < cs.ranges.length; i += 2) if (c >= cs.ranges[i]! && c <= cs.ranges[i + 1]!) { hit = true; break; }
  return hit !== cs.negated;
}

function codePoints(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) { const c = s.codePointAt(i)!; out.push(c); if (c > 0xffff) i++; }
  return out;
}
function fromCodePoints(cps: readonly number[]): string {
  let s = '';
  for (const c of cps) s += String.fromCodePoint(c);
  return s;
}

/** Rules that only look at the inserted text (single line, charset, letter case). */
export function filterInserted(filters: readonly InputFilter[], s: string): string {
  let out = s;
  for (const f of filters) {
    if (f.kind === 'singleLine') out = out.replace(/\r\n|\n|\r/g, ' ');
    else if (f.kind === 'charset') {
      const cs = parseCharset(f.spec), fold = cs.named === 'digits' || cs.named === 'decimal';
      const kept: number[] = [];
      for (const c0 of codePoints(out)) { const c = fold ? foldFullwidth(c0) : c0; if (allows(cs, c)) kept.push(c); }
      out = fromCodePoints(kept);
    } else if (f.kind === 'transform') out = f.to === 'upper' ? out.toUpperCase() : out.toLowerCase();
  }
  return out;
}

/** Filtered edit: replace [start, end) with text, caret at caret. */
export interface FilteredEdit { readonly start: number; readonly end: number; readonly text: string; readonly caret: number }

function isSlot(p: number): boolean { return p === 0x23 || p === 0x41 || p === 0x2a; }
function fits(p: number, c: number): boolean {
  if (p === 0x23) return isDigit(c);
  if (p === 0x41) return /^\p{Alphabetic}$/u.test(String.fromCodePoint(c));
  if (p === 0x2a) return !/^\p{Cc}$/u.test(String.fromCodePoint(c));
  return false;
}

/** Grapheme cluster boundaries (Intl.Segmenter on the Web when present; else by code point). */
function graphemeEnds(s: string): number[] {
  const out: number[] = [];
  // F6: use the standard name without probing the global object.
  const seg = typeof Intl === 'undefined' ? undefined : Intl?.Segmenter;
  if (seg !== undefined) {
    for (const part of new seg(undefined, { granularity: 'grapheme' }).segment(s)) out.push(part.index + part.segment.length);
    return out;
  }
  for (let i = 0; i < s.length; i++) { const c = s.codePointAt(i)!; if (c > 0xffff) i++; out.push(i + 1); }
  return out;
}

/**
 * Runs the rules before replacing [start, end) of text with inserted (as FilterSet::apply in filter.rs). `composingLength` is the composition length excluded from limits;
 * `backward` is the deletion direction (used when the mask skips literals). Returns null: the insertion was filtered out entirely and the edit is void.
 */
export function applyFilters(filters: readonly InputFilter[], text: string, start: number, end: number, inserted: string, composingLength = 0, backward = true): FilteredEdit | null {
  const len = text.length;
  const a = Math.max(0, Math.min(len, start)), b = Math.max(a, Math.min(len, end));
  const filtered = filterInserted(filters, inserted);
  if (inserted.length > 0 && filtered.length === 0) return null;
  let pattern: string | null = null, max = -1;
  for (const f of filters) {
    if (f.kind === 'mask' && pattern === null) pattern = f.pattern;
    if (f.kind === 'maxLength') max = max < 0 ? f.value : Math.min(max, f.value);
  }
  const room = (e: FilteredEdit): number => max < 0 ? Infinity : Math.max(0, max - Math.max(0, len - (e.end - e.start) - composingLength));
  if (pattern !== null) {
    const pat = codePoints(pattern);
    for (let typed = filtered; ;) {
      const masked = applyMask(pat, text, a, b, typed, backward);
      if (masked === null) return null;
      // Over the limit, less of what was typed goes in; the mask may have moved old characters, which all stay.
      if (typed.length === 0 || masked.text.length <= room(masked)) return masked.start === masked.end && masked.text.length === 0 ? null : masked;
      let cut = 0;
      for (const e of graphemeEnds(typed)) { if (e < typed.length) cut = e; }
      if (cut === 0) return null;
      typed = typed.substring(0, cut);
    }
  }
  let edit: FilteredEdit = { start: a, end: b, text: filtered, caret: a + filtered.length };
  if (max >= 0) {
    const fit = room(edit);
    if (edit.text.length > fit) {
      let cut = 0;
      for (const e of graphemeEnds(edit.text)) { if (e <= fit) cut = e; else break; }
      if (cut === 0 && inserted.length > 0) return null;
      const lost = edit.text.length - cut;
      edit = { start: edit.start, end: edit.end, text: edit.text.substring(0, cut), caret: Math.min(edit.start + cut, Math.max(edit.start, edit.caret - lost)) };
    }
  }
  if (edit.start === edit.end && edit.text.length === 0) return null;
  return edit;
}

function applyMask(pat: readonly number[], text: string, a: number, b: number, ins: string, backward: boolean): FilteredEdit | null {
  const tc = codePoints(text);
  const unitToChar = (u: number): number => codePoints(text.substring(0, u)).length;
  let ca = unitToChar(a), cb = unitToChar(b);
  // Where each character of the field stands in the mask: is it one of its literals, and after how many of them. A
  // character that found no slot leaves a gap, so a literal is not always at the index it has in the mask.
  const places: { literal: boolean; literals: number }[] = [];
  for (let i = 0, j = 0, literals = 0; i < tc.length; i++, j++) {
    const ch = tc[i]!;
    while (j < pat.length && !isSlot(pat[j]!) && pat[j] !== ch) { j++; literals++; }
    let literal = j < pat.length && !isSlot(pat[j]!);
    if (!literal && j < pat.length && !fits(pat[j]!, ch)) {
      let k = j;
      while (k < pat.length && isSlot(pat[k]!)) k++;
      if (pat[k] === ch) {
        literals += pat.slice(j, k).filter((p) => !isSlot(p)).length;
        j = k; literal = true;
      }
    }
    places.push({ literal, literals });
    if (literal) literals++;
  }
  const literalAt = (i: number): boolean => places[i]?.literal === true;
  if (ins.length === 0 && ca < cb) {
    let all = true;
    for (let i = ca; i < cb; i++) if (!literalAt(i)) { all = false; break; }
    if (all) {
      if (backward) { while (ca > 0 && literalAt(ca - 1)) ca--; ca = Math.max(0, ca - 1); }
      else { while (cb < tc.length && literalAt(cb)) cb++; cb = Math.min(tc.length, cb + 1); }
    }
  }
  // Each with the group it stands in: the characters typed now have none to go back to.
  const raw: { ch: number; from: number }[] = [];
  const old = (i: number): void => { if (!literalAt(i)) raw.push({ ch: tc[i]!, from: places[i]!.literals }); };
  for (let i = 0; i < ca; i++) old(i);
  const ic = codePoints(ins).map(foldFullwidth);
  const caretRaw = raw.length + ic.length;
  for (const ch of ic) raw.push({ ch, from: 0 });
  for (let i = cb; i < tc.length; i++) old(i);
  // Literals only come with a character behind them. An old character that fits no slot here stays in its own group.
  const out: number[] = [];
  const literalOut: boolean[] = [];
  let group = 0;
  const caretAfter: number[] = new Array<number>(raw.length + 1).fill(0);
  let j = 0, r = 0;
  while (j < pat.length && r < raw.length) {
    if (!isSlot(pat[j]!)) { out.push(pat[j]!); literalOut.push(true); j++; group++; continue; }
    const { ch, from } = raw[r]!;
    if (fits(pat[j]!, ch)) { out.push(ch); literalOut.push(false); j++; }
    else if (from > group) {
      while (j < pat.length && isSlot(pat[j]!)) j++;
      continue;
    }
    r++;
    caretAfter[r] = out.length;
  }
  let keep = out.length;
  while (keep > 0 && literalOut[keep - 1]) keep--;
  out.length = keep;
  for (let k = r + 1; k <= raw.length; k++) caretAfter[k] = out.length;
  for (let k = 0; k < caretAfter.length; k++) caretAfter[k] = Math.min(caretAfter[k]!, out.length);
  const caretChars = caretAfter[Math.min(caretRaw, raw.length)]!;
  if (ins.length > 0) {
    const from = caretRaw - ic.length;
    let placed = false;
    for (let k = from; k < caretRaw; k++) if (caretAfter[k + 1]! > caretAfter[k]!) { placed = true; break; }
    if (!placed && caretAfter[from] === caretChars) return null;
  }
  const next = fromCodePoints(out);
  const caret = fromCodePoints(out.slice(0, caretChars)).length;
  let p = 0;
  while (p < text.length && p < next.length && text.charCodeAt(p) === next.charCodeAt(p)) p++;
  let s = 0;
  while (s < text.length - p && s < next.length - p && text.charCodeAt(text.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s++;
  if (ins.length > 0 && next === text) {
    // The same characters again: they were taken, though nothing looks different. The edit restates them, so that it is not a refusal.
    const start = Math.min(a, caret), end = Math.max(b, caret);
    return { start, end, text: text.substring(start, end), caret };
  }
  return { start: p, end: text.length - s, text: next.substring(p, next.length - s), caret };
}
