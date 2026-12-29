/** Parsing of `<Path>` attribute text shared by the native adapter and the Web host. No imports, no regular expressions
 *  (the static TS subset compiles this file natively). */

/** The numbers of a whitespace / comma separated list (entries that are not numbers become NaN). */
export function numberList(v: string): number[] {
  const out: number[] = [];
  let cur = '';
  for (let i = 0; i <= v.length; i++) {
    const c = i < v.length ? v.charCodeAt(i) : 32;
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 44) {
      if (cur !== '') out.push(Number(cur));
      cur = '';
    } else cur += v.substring(i, i + 1);
  }
  return out;
}
function finite(x: number): boolean { return x === x && x !== Infinity && x !== -Infinity; }

/** `viewBox` → [x, y, w, h] or null. */
export function parseViewBox(v: string | null | undefined): [number, number, number, number] | null {
  if (v === null || v === undefined) return null;
  const n = numberList(v);
  if (n.length !== 4) return null;
  for (const x of n) if (!finite(x)) return null;
  if (!(n[2]! > 0 && n[3]! > 0)) return null;
  return [n[0]!, n[1]!, n[2]!, n[3]!];
}
/** preserveAspectRatio → [align 0 none | 1..9 (xMin/xMid/xMax × YMin/YMid/YMax, row-major), slice 0 | 1]. */
export function parseAspect(v: string | null | undefined): [number, number] {
  if (v === null || v === undefined) return [5, 0];
  const t = v.trim();
  const sp = t.indexOf(' ');
  const a = sp < 0 ? t : t.substring(0, sp);
  const m = sp < 0 ? 'meet' : t.substring(sp + 1).trim();
  if (a === 'none') return [0, 0];
  const x = ['xMin', 'xMid', 'xMax'].indexOf(a.substring(0, 4)), y = ['YMin', 'YMid', 'YMax'].indexOf(a.substring(4));
  return [x < 0 || y < 0 ? 5 : y * 3 + x + 1, m === 'slice' ? 1 : 0];
}
/** Dash array text → numbers (empty: solid). */
export function parseDash(v: string | null | undefined): number[] {
  if (v === null || v === undefined) return [];
  const t = v.trim();
  if (t === '' || t === 'none') return [];
  const out: number[] = [];
  for (const x of numberList(t)) if (finite(x)) out.push(x);
  return out;
}

// ───────── shapes, transforms, gradients ─────────

function n(v: string | null | undefined, d: number): number {
  if (v === null || v === undefined || v.trim() === '') return d;
  const x = Number(v);
  return finite(x) ? x : d;
}
function num(x: number): string { return String(x); }
function arc(rx: number, ry: number, x: number, y: number): string { return 'A' + num(rx) + ' ' + num(ry) + ' 0 0 1 ' + num(x) + ' ' + num(y); }

/** A shape's geometry (`<Circle cx cy r>`, `<Rect x y width height rx ry>`, …) as path data, following the SVG 2 equivalent paths (so trim,
 *  dashes and markers start where a browser starts them: circles and ellipses at (cx + r, cy) going clockwise, rectangles at (x + rx, y)).
 *  `''` when the shape is not rendered (a zero radius or size, fewer than two points). `get` reads an attribute (null when not set). */
export function shapeD(tag: string, get: (name: string) => string | null | undefined): string {
  if (tag === 'path') return get('d') ?? '';
  if (tag === 'circle' || tag === 'ellipse') {
    const cx = n(get('cx'), 0), cy = n(get('cy'), 0);
    let rx = tag === 'circle' ? n(get('r'), 0) : n(get('rx'), NaN), ry = tag === 'circle' ? rx : n(get('ry'), NaN);
    // SVG 2: an ellipse's missing radius is the other one (auto)
    if (rx !== rx) rx = ry;
    if (ry !== ry) ry = rx;
    if (!(rx > 0 && ry > 0)) return '';
    return 'M' + num(cx + rx) + ' ' + num(cy) + arc(rx, ry, cx, cy + ry) + arc(rx, ry, cx - rx, cy) + arc(rx, ry, cx, cy - ry) + arc(rx, ry, cx + rx, cy) + 'Z';
  }
  if (tag === 'rect') {
    const x = n(get('x'), 0), y = n(get('y'), 0), w = n(get('width'), 0), h = n(get('height'), 0);
    if (!(w > 0 && h > 0)) return '';
    let rx = n(get('rx'), NaN), ry = n(get('ry'), NaN);
    if (rx !== rx) rx = ry;
    if (ry !== ry) ry = rx;
    if (!(rx > 0 && ry > 0)) return 'M' + num(x) + ' ' + num(y) + 'H' + num(x + w) + 'V' + num(y + h) + 'H' + num(x) + 'Z';
    rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
    return 'M' + num(x + rx) + ' ' + num(y) + 'H' + num(x + w - rx) + arc(rx, ry, x + w, y + ry) + 'V' + num(y + h - ry) + arc(rx, ry, x + w - rx, y + h) +
      'H' + num(x + rx) + arc(rx, ry, x, y + h - ry) + 'V' + num(y + ry) + arc(rx, ry, x + rx, y) + 'Z';
  }
  if (tag === 'line') return 'M' + num(n(get('x1'), 0)) + ' ' + num(n(get('y1'), 0)) + 'L' + num(n(get('x2'), 0)) + ' ' + num(n(get('y2'), 0));
  if (tag === 'polyline' || tag === 'polygon') {
    const p = numberList(get('points') ?? '');
    let d = '';
    // SVG: an odd number of coordinates is an error; the points before it are drawn
    for (let i = 0; i + 1 < p.length; i += 2) {
      if (!finite(p[i]!) || !finite(p[i + 1]!)) break;
      d += (i === 0 ? 'M' : 'L') + num(p[i]!) + ' ' + num(p[i + 1]!);
    }
    if (d.indexOf('L') < 0) return '';
    return tag === 'polygon' ? d + 'Z' : d;
  }
  return '';
}

/** [a, b, c, d, e, f] products: `m` after `k` (m ∘ k). */
function mul(m: number[], k: number[]): number[] {
  return [m[0]! * k[0]! + m[2]! * k[1]!, m[1]! * k[0]! + m[3]! * k[1]!, m[0]! * k[2]! + m[2]! * k[3]!, m[1]! * k[2]! + m[3]! * k[3]!,
    m[0]! * k[4]! + m[2]! * k[5]! + m[4]!, m[1]! * k[4]! + m[3]! * k[5]! + m[5]!];
}

/** An SVG `transform` list (`translate`, `scale`, `rotate(a [cx cy])`, `skewX`, `skewY`, `matrix`; degrees; applied right to left as in SVG)
 *  → [a, b, c, d, e, f]. `null` for no attribute; an unparsable list is the identity up to the error (as SVG ignores the attribute, we keep
 *  what parsed: callers warn). */
export function parseTransform(v: string | null | undefined): number[] | null {
  if (v === null || v === undefined) return null;
  let m = [1, 0, 0, 1, 0, 0];
  let i = 0;
  const s = v;
  while (i < s.length) {
    const open = s.indexOf('(', i);
    if (open < 0) break;
    const close = s.indexOf(')', open);
    if (close < 0) break;
    let name = s.substring(i, open).trim();
    if (name.startsWith(',')) name = name.substring(1).trim();
    const a = numberList(s.substring(open + 1, close));
    for (const x of a) if (!finite(x)) return m;
    const rad = (deg: number): number => deg * Math.PI / 180;
    let k: number[] | null = null;
    if (name === 'matrix' && a.length === 6) k = a;
    else if (name === 'translate' && (a.length === 1 || a.length === 2)) k = [1, 0, 0, 1, a[0]!, a.length === 2 ? a[1]! : 0];
    else if (name === 'scale' && (a.length === 1 || a.length === 2)) k = [a[0]!, 0, 0, a.length === 2 ? a[1]! : a[0]!, 0, 0];
    else if (name === 'rotate' && (a.length === 1 || a.length === 3)) {
      const c = Math.cos(rad(a[0]!)), sn = Math.sin(rad(a[0]!));
      k = [c, sn, -sn, c, 0, 0];
      if (a.length === 3) k = mul([1, 0, 0, 1, a[1]!, a[2]!], mul(k, [1, 0, 0, 1, -a[1]!, -a[2]!]));
    } else if (name === 'skewX' && a.length === 1) k = [1, 0, Math.tan(rad(a[0]!)), 1, 0, 0];
    else if (name === 'skewY' && a.length === 1) k = [1, Math.tan(rad(a[0]!)), 0, 1, 0, 0];
    if (k === null) return m;
    m = mul(m, k);
    i = close + 1;
  }
  return m;
}

/** The serialized form of a {@link Gradient} value (`svg.ts`): `lapis-gradient:` and the GradientRec numbers
 *  [kind (1 linear, 2 radial), units (0 userSpaceOnUse, 1 objectBoundingBox), spread (0 pad, 1 reflect, 2 repeat), p0..p5, count,
 *  (offset, 0xRRGGBBAA) × count]. Linear p = x1 y1 x2 y2; radial p = cx cy r fx fy. */
export const GRADIENT_PREFIX = 'lapis-gradient:';
export function parseGradient(v: string | null | undefined): number[] | null {
  if (v === null || v === undefined || !v.startsWith(GRADIENT_PREFIX)) return null;
  const a = numberList(v.substring(GRADIENT_PREFIX.length));
  if (a.length < 10 || (a[0] !== 1 && a[0] !== 2) || a.length !== 10 + 2 * a[9]!) return null;
  for (const x of a) if (!finite(x)) return null;
  return a;
}
/** A short content hash (FNV-1a, base 36) for element ids (`lapis-g-…`, `lapis-c-…`). */
export function contentId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
}
