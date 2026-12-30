// @lapisui/core/input: declarative filter rules.
// Rules are plain data, sent with the session config to the platform-side EditCore (filter.rs of crates/lapis-edit) and run synchronously before the IME callback returns; Web and the in-memory test host
// run applyFilters here (matching filter.rs rule by rule) on beforeinput. Order: single line, charset, letter case, mask, maxLength.
//
//   <Input filter={[charset('digits')]} maxLength={6} />
//   <Input filter={[mask('###-####-####')]} inputMode="tel" />

export type InputFilter =
  | { readonly kind: 'maxLength'; readonly value: number }
  | { readonly kind: 'charset'; readonly spec: string }
  | { readonly kind: 'singleLine' }
  | { readonly kind: 'mask'; readonly pattern: string }
  | { readonly kind: 'transform'; readonly to: 'upper' | 'lower' };

/** Allowed characters: `digits`, `decimal`, `hex`, `ascii` or one character class (`[0-9a-fA-F-]`, `[^ ]`; not full regex). `digits` / `decimal` first map full-width digits and signs to half-width. */
export function charset(spec: 'digits' | 'decimal' | 'hex' | 'ascii' | string): InputFilter {
  parseCharset(spec);
  return { kind: 'charset', spec };
}
/** Mask: `#` digit, `A` letter (Unicode Alphabetic, including caseless scripts such as Chinese), `*` any (except control characters), others are literals; literals are inserted on input and skipped on delete. */
export function mask(pattern: string): InputFilter {
  if (pattern.length === 0) throw new Error('lapis: mask: empty pattern');
  return { kind: 'mask', pattern };
}
/** Case conversion (after commit). */
export function letterCase(to: 'upper' | 'lower'): InputFilter {
  return { kind: 'transform', to };
}
/** Counts UTF-16 code units (as DOM maxLength); composition is not counted and is truncated on commit. The `maxLength` attribute is this rule. */
export function maxLength(value: number): InputFilter {
  if (!(value >= 0) || Math.floor(value) !== value) throw new Error('lapis: maxLength: expected a non-negative integer');
  return { kind: 'maxLength', value };
}
/** Implied by `<Input>`: newlines become spaces (like pasting into a browser `<input>`). */
export function singleLine(): InputFilter {
  return { kind: 'singleLine' };
}

const RS = '\u001e';
const US = '\u001f';

// The segment carries one rule per range. Only the first US separates the kind and payload.
export function encodeRule(f: InputFilter): string {
  switch (f.kind) {
    case 'maxLength': return 'maxLength' + US + String(f.value);
    case 'charset': return 'charset' + US + f.spec;
    case 'singleLine': return 'singleLine';
    case 'mask': return 'mask' + US + f.pattern;
    case 'transform': return 'transform' + US + f.to;
  }
}

/** Legacy string codec for callers of lapis/input. */
export function encodeFilters(filters: readonly InputFilter[]): string {
  return filters.map(encodeRule).join(RS);
}

/** Decode a legacy filter list. */
export function decodeFilters(spec: string): InputFilter[] {
  const out: InputFilter[] = [];
  if (spec.length === 0) return out;
  for (const item of spec.split(RS)) {
    if (item.length === 0) continue;
    const at = item.indexOf(US);
    const kind = at < 0 ? item : item.substring(0, at), arg = at < 0 ? '' : item.substring(at + 1);
    if (kind === 'maxLength') out.push(maxLength(Number(arg)));
    else if (kind === 'charset') out.push(charset(arg));
    else if (kind === 'singleLine') out.push(singleLine());
    else if (kind === 'mask') out.push(mask(arg));
    else if (kind === 'transform') { if (arg !== 'upper' && arg !== 'lower') throw new Error('lapis: transform: expected upper or lower'); out.push(letterCase(arg)); }
    else throw new Error('lapis: unknown filter ' + kind);
  }
  return out;
}

/** Parsed charset (used by filter-engine.ts). */
export interface Charset { named: string; ranges: number[]; negated: boolean }

export function parseCharset(spec: string): Charset {
  if (spec === 'digits' || spec === 'decimal' || spec === 'hex' || spec === 'ascii') return { named: spec, ranges: [], negated: false };
  if (spec.length < 2 || spec.charAt(0) !== '[' || spec.charAt(spec.length - 1) !== ']') throw new Error('lapis: charset: expected digits, decimal, hex, ascii or a [class], got ' + JSON.stringify(spec));
  let inner = spec.substring(1, spec.length - 1);
  let negated = false;
  if (inner.charAt(0) === '^') { negated = true; inner = inner.substring(1); }
  const chars: number[] = [], escaped: boolean[] = [];
  for (let i = 0; i < inner.length; i++) {
    let c = inner.codePointAt(i)!;
    if (c > 0xffff) i++;
    if (c === 0x5c) {
      i++;
      if (i >= inner.length) throw new Error('lapis: charset: dangling escape');
      c = inner.codePointAt(i)!;
      if (c > 0xffff) i++;
      chars.push(c); escaped.push(true);
    } else { chars.push(c); escaped.push(false); }
  }
  const ranges: number[] = [];
  for (let i = 0; i < chars.length;) {
    if (i + 2 < chars.length && chars[i + 1] === 0x2d && !escaped[i + 1]) {
      if (chars[i + 2]! < chars[i]!) throw new Error('lapis: charset: reversed range');
      ranges.push(chars[i]!, chars[i + 2]!); i += 3;
    } else { ranges.push(chars[i]!, chars[i]!); i++; }
  }
  return { named: '', ranges, negated };
}
