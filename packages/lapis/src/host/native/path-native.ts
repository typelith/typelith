/** `<Path>` / `<Svg>` on the native host: the adapter forwards the vector attributes here; path data goes to the Rust UI thread as
 *  text (parsed there by lapis-path), the rest as one number array (crates/lapis/src/ui/path.rs, Attrs::from_nums). `<Svg>`
 *  (kind 11) and its shapes (kind 12): a shape's geometry attributes (cx / r, x / y / width / height, points, …) become path data here
 *  (path-attrs.ts shapeD), `transform` becomes a matrix, gradients travel as their GradientRec numbers; `clipPath` works on any node. */
import { getNativeHost, getNativeSession } from './native.js';
import { ATTR_CLIP_PATH } from '../../dom/attr-ids.js';
import { parseColor } from '../../styling/color.js';
import { parseViewBox, parseAspect, parseDash, parseGradient, parseTransform, shapeD } from '../../graphics/path-attrs.js';

/** Attribute names this module owns (all vector kinds). */
const NAMES = new Set(['d', 'viewBox', 'preserveAspectRatio', 'fill', 'fillRule', 'fillOpacity', 'stroke', 'strokeWidth', 'strokeOpacity',
  'strokeLinecap', 'strokeLinejoin', 'strokeMiterlimit', 'strokeDasharray', 'strokeDashoffset', 'strokeStart', 'strokeEnd', 'vectorEffect',
  'hitTest', 'hitSlop', 'transform']);
/** Shape geometry attributes (kind 12): they make the path data. */
const GEOMETRY = new Set(['cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points']);

export interface PathState { attrs: Map<string, string>; bound: number; tag: string; clip: string | null; clipRule: string | null }

function state(node: number): PathState {
  const states = getNativeSession().paths;
  let s = states.get(node);
  if (s === undefined) { s = { attrs: new Map(), bound: 0, tag: '', clip: null, clipRule: null }; states.set(node, s); }
  return s;
}

/** A shape node (kind 12) was created for `<Circle>` / `<Rect>` / … (`tag` = the SVG element name). */
export function registerShape(node: number, tag: string): void { state(node).tag = tag; }

/** [kind, value, gradient numbers]: kind 0 unset, 1 none, 2 currentColor, 3 color, 4 gradient. */
function paint(v: string | undefined): [number, number, number[]] {
  if (v === undefined) return [0, 0, []];
  const t = v.trim();
  if (t === 'none') return [1, 0, []];
  if (t === 'currentColor' || t === 'currentcolor') return [2, 0, []];
  const g = parseGradient(t);
  if (g !== null) return [4, 0, g];
  const c = parseColor(t);
  if (c < 0) throw new Error('lapis: <Path> color ' + JSON.stringify(v) + ' is not a color (use #rrggbb[aa], rgb(), none, currentColor or a gradient; theme colors go in classes: fill-primary)');
  return [3, c, []];
}

function num(v: string | undefined): number { return v === undefined ? NaN : Number(v); }
function choice(v: string | undefined, names: string[]): number { if (v === undefined) return NaN; const k = names.indexOf(v); return k < 0 ? 0 : k; }

/** The Attrs::from_nums encoding (NaN = not set; inheritable attributes stay NaN so `<G>` / `<Svg>` values reach the shapes). */
export function encodePathAttrs(a: ReadonlyMap<string, string>, bound: number): number[] {
  const vb = parseViewBox(a.get('viewBox')) ?? [NaN, NaN, NaN, NaN];
  const [align, slice] = parseAspect(a.get('preserveAspectRatio'));
  const [fk, fc, fg] = paint(a.get('fill')), [sk, sc, sg] = paint(a.get('stroke'));
  const hit = ['painted', 'fill', 'stroke', 'bounds', 'none'].indexOf(a.get('hitTest') ?? 'painted');
  const t = parseTransform(a.get('transform')) ?? [NaN, NaN, NaN, NaN, NaN, NaN];
  const dash = parseDash(a.get('strokeDasharray'));
  const rule = a.get('fillRule');
  return [vb[0]!, vb[1]!, vb[2]!, vb[3]!, align, slice, fk, fc, sk, sc, num(a.get('strokeWidth')), num(a.get('fillOpacity')), num(a.get('strokeOpacity')),
    choice(a.get('strokeLinecap'), ['butt', 'round', 'square']), choice(a.get('strokeLinejoin'), ['miter', 'round', 'bevel']), num(a.get('strokeMiterlimit')),
    rule === undefined ? NaN : rule === 'evenodd' ? 1 : 0,
    num(a.get('strokeStart')), num(a.get('strokeEnd')), num(a.get('strokeDashoffset')), a.get('vectorEffect') === 'non-scaling-stroke' ? 1 : 0,
    Math.max(hit, 0), num(a.get('hitSlop')), bound, t[0]!, t[1]!, t[2]!, t[3]!, t[4]!, t[5]!, dash.length, fg.length, sg.length, ...dash, ...fg, ...sg];
}

/** A vector attribute of a `<Path>` / `<Svg>` / shape node (kinds 10–12); false when `name` is not one. */
export function setPathAttribute(node: number, name: string, value: string | null): boolean {
  const s = state(node);
  const geometry = s.tag !== '' && s.tag !== 'path' && GEOMETRY.has(name);
  if (!NAMES.has(name) && !geometry) return false;
  if (value === null) s.attrs.delete(name); else s.attrs.set(name, value);
  if (name === 'd' || geometry) {
    const d = s.tag === '' ? value ?? '' : shapeD(s.tag, k => s.attrs.get(k));
    const at = getNativeHost().setPathData(node, d);
    if (at >= 0) console.error('lapis: <' + (s.tag === '' ? 'Path' : s.tag) + '> path data has an error at offset ' + at + ' (drawn up to there, as SVG): ' + JSON.stringify(d));
    return true;
  }
  getNativeHost().setPathAttrs(node, encodePathAttrs(s.attrs, s.bound));
  return true;
}

/** `clipPath` (ATTR_CLIP_PATH) or `clipRule` on any node. */
export function setClipAttribute(node: number, id: number, value: string | null): void {
  const s = state(node);
  if (id === ATTR_CLIP_PATH) s.clip = value; else s.clipRule = value;
  const at = getNativeHost().setClipPath(node, s.clip ?? '', s.clipRule === 'evenodd' ? 1 : 0);
  if (at >= 0) console.error('lapis: clipPath has an error at offset ' + at + ' (clipped up to there, as SVG): ' + JSON.stringify(s.clip));
}

/** A trim / dash offset channel (Prop 10 / 11 / 12) bound to a compositor value: SetPath then keeps that channel. */
export function setPathBound(node: number, prop: number, on: boolean): void {
  if (prop < 10 || prop > 12) return;
  const s = state(node), bit = 1 << (prop - 10);
  const next = on ? s.bound | bit : s.bound & ~bit;
  if (next === s.bound) return;
  s.bound = next;
  getNativeHost().setPathAttrs(node, encodePathAttrs(s.attrs, s.bound));
}

export function forgetPath(node: number): void { getNativeSession().paths.delete(node); }
