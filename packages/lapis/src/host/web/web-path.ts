/** `<Path>` / `<Svg>` on the Web host: the browser's own SVG.
 *
 *  - `<Path>` (standalone): the layout box is an inline `<svg>` holding one `<path>`. Paint attributes are SVG presentation attributes on
 *    the `<svg>` (so `fill-*` / `stroke-*` classes on it win over them, and the path inherits both); the geometry and the
 *    trim live on the `<path>`.
 *  - `<Svg>` (phase 2): an inline `<svg>` (viewBox, preserveAspectRatio, inherited paint); its shapes are SVG children made with
 *    `createElementNS` (`path` / `circle` / `ellipse` / `rect` / `line` / `polyline` / `polygon` / `g`) carrying their own presentation
 *    attributes, geometry, `transform` and trim.
 *  - Trim uses `pathLength="1"` with a dash pattern; with a dash array as well it is composed from `getTotalLength()`.
 *  - Gradients (phase 2) and `<G clipPath>` become `<linearGradient>` / `<radialGradient>` / `<clipPath>` elements in one hidden `<svg>` per
 *    document ([`WebDefs`]; ids are document-wide, so one shared `<defs>` serves every `<svg>`), referenced by `url(#lapis-g-<hash>)`;
 *    HTML elements' `clipPath` is CSS `clip-path: path(…)`. */
import { parseViewBox, parseDash, parseGradient, contentId } from '../../graphics/path-attrs.js';

/** The DOM surface this module needs (a subset of the Web host's BrowserNode). */
export interface SvgNode {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  insertBefore(child: SvgNode, before: SvgNode | null): void;
  removeChild?(child: SvgNode): void;
  style: { [key: string]: string };
  getTotalLength?(): number;
}
export interface SvgDocument { createElementNS(ns: string, tag: string): SvgNode; body?: SvgNode | null }

const SVG = 'http://www.w3.org/2000/svg';
/** Lapis name → SVG presentation attribute. */
const PAINT: Record<string, string> = {
  fill: 'fill', fillRule: 'fill-rule', fillOpacity: 'fill-opacity', stroke: 'stroke', strokeWidth: 'stroke-width', strokeOpacity: 'stroke-opacity',
  strokeLinecap: 'stroke-linecap', strokeLinejoin: 'stroke-linejoin', strokeMiterlimit: 'stroke-miterlimit',
};
const HIT: Record<string, string> = { painted: 'visiblePainted', fill: 'visibleFill', stroke: 'visibleStroke', bounds: 'bounding-box', none: 'none' };
/** Shape geometry attributes written as they are. */
const GEOMETRY = ['cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points', 'd'];
const TRIM = ['strokeDasharray', 'strokeDashoffset', 'strokeStart', 'strokeEnd'];

function put(node: SvgNode, key: string, v: string | null | undefined): void { if (v === null || v === undefined) node.removeAttribute(key); else node.setAttribute(key, v); }

const perDocument = new WeakMap<SvgDocument, WebDefs>();

/** Gradient and clip-path definitions for one document: a hidden `<svg>` with one element per distinct content, reference-counted. */
export class WebDefs {
  private svg: SvgNode | null = null;
  private readonly entries = new Map<string, { node: SvgNode; refs: number }>();
  private constructor(private readonly doc: SvgDocument) {}
  /** The definitions of `doc` (one per document: element ids are document-wide, and several apps may render into one page). */
  static of(doc: SvgDocument): WebDefs {
    let d = perDocument.get(doc);
    if (d === undefined) { d = new WebDefs(doc); perDocument.set(doc, d); }
    return d;
  }
  private host(): SvgNode {
    if (this.svg === null) {
      const svg = this.doc.createElementNS(SVG, 'svg');
      svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
      svg.style['position'] = 'absolute'; svg.style['width'] = '0'; svg.style['height'] = '0'; svg.style['overflow'] = 'hidden';
      this.doc.body?.insertBefore(svg, null);
      this.svg = svg;
    }
    return this.svg;
  }
  /** Takes a reference to the definition `id` (made by `make` the first time). */
  acquire(id: string, make: () => SvgNode): void {
    const e = this.entries.get(id);
    if (e) { e.refs++; return; }
    const node = make();
    node.setAttribute('id', id);
    this.host().insertBefore(node, null);
    this.entries.set(id, { node, refs: 1 });
  }
  release(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (--e.refs > 0) return;
    this.entries.delete(id);
    this.svg?.removeChild?.(e.node);
  }
  has(id: string): boolean { return this.entries.has(id); }
  /** A gradient value (`lapis-gradient:…`) → its element id; null when `text` is not a gradient. */
  gradient(text: string): string | null {
    const g = parseGradient(text);
    if (g === null) return null;
    const id = 'lapis-g-' + contentId(text);
    this.acquire(id, () => {
      const el = this.doc.createElementNS(SVG, g[0] === 1 ? 'linearGradient' : 'radialGradient');
      el.setAttribute('gradientUnits', g[1] === 0 ? 'userSpaceOnUse' : 'objectBoundingBox');
      el.setAttribute('spreadMethod', g[2] === 1 ? 'reflect' : g[2] === 2 ? 'repeat' : 'pad');
      const names = g[0] === 1 ? ['x1', 'y1', 'x2', 'y2'] : ['cx', 'cy', 'r', 'fx', 'fy'];
      names.forEach((name, k) => el.setAttribute(name, String(g[3 + k])));
      for (let k = 0; k < g[9]!; k++) {
        const c = g[11 + 2 * k]! >>> 0, stop = this.doc.createElementNS(SVG, 'stop');
        stop.setAttribute('offset', String(g[10 + 2 * k]));
        stop.setAttribute('stop-color', '#' + ((c >>> 8) + 0x1000000).toString(16).substring(1));
        stop.setAttribute('stop-opacity', String((c & 255) / 255));
        el.insertBefore(stop, null);
      }
      return el;
    });
    return id;
  }
  /** A `<clipPath>` for path data `d` (user units of the referencing element) → its id. */
  clip(d: string, rule: string | null): string {
    const id = 'lapis-c-' + contentId((rule ?? '') + ':' + d);
    this.acquire(id, () => {
      const el = this.doc.createElementNS(SVG, 'clipPath'), p = this.doc.createElementNS(SVG, 'path');
      p.setAttribute('d', d);
      if (rule !== null) p.setAttribute('clip-rule', rule);
      el.insertBefore(p, null);
      return el;
    });
    return id;
  }
}

/** One element's vector attributes: paint on `paintNode`, geometry / trim on `shapeNode` (the same node for shapes). */
class VectorAttrs {
  private readonly attrs = new Map<string, string>();
  /** Definition ids this element holds (fill gradient, stroke gradient, clip path). */
  private readonly held = new Map<string, string>();
  private slop: SvgNode | null = null;
  constructor(readonly paintNode: SvgNode, readonly shapeNode: SvgNode | null, private readonly doc: SvgDocument, private readonly defs: WebDefs) {}

  private hold(slot: string, id: string | null): void {
    const old = this.held.get(slot);
    if (old === id) {
      if (id !== null) this.defs.release(id); // acquire counted twice
      return;
    }
    if (old !== undefined) { this.defs.release(old); this.held.delete(slot); }
    if (id !== null) this.held.set(slot, id);
  }

  /** A vector attribute; false when `name` is not one (the host handles it). */
  set(name: string, value: string | null): boolean {
    const shape = this.shapeNode;
    const known = name in PAINT || TRIM.indexOf(name) >= 0 || ['vectorEffect', 'hitTest', 'hitSlop', 'transform', 'clipPath', 'clipRule'].indexOf(name) >= 0 ||
      (shape !== null && GEOMETRY.indexOf(name) >= 0);
    if (!known) return false;
    if (value === null) this.attrs.delete(name); else this.attrs.set(name, value);
    if (name === 'fill' || name === 'stroke') {
      const id = value === null ? null : this.defs.gradient(value);
      this.hold(name, id);
      put(this.paintNode, name, id !== null ? 'url(#' + id + ')' : value);
      this.syncSlop();
      return true;
    }
    if (name in PAINT) { put(this.paintNode, PAINT[name]!, value); this.syncSlop(); return true; }
    if (name === 'clipPath' || name === 'clipRule') {
      const d = this.attrs.get('clipPath');
      const id = d === undefined ? null : this.defs.clip(d, this.attrs.get('clipRule') ?? null);
      this.hold('clip', id);
      put(this.paintNode, 'clip-path', id === null ? null : 'url(#' + id + ')');
      return true;
    }
    if (shape === null) return true;
    if (name === 'transform') { put(shape, 'transform', value); return true; }
    if (name === 'vectorEffect') { put(shape, 'vector-effect', value); return true; }
    if (name === 'hitTest') { put(shape, 'pointer-events', value === null ? null : HIT[value] ?? 'visiblePainted'); return true; }
    if (name === 'hitSlop') { this.syncSlop(); return true; }
    if (GEOMETRY.indexOf(name) >= 0) {
      put(shape, name, value);
      if (this.slop && name === 'd') put(this.slop, 'd', value);
      if (this.attrs.has('strokeDasharray')) this.syncDash(); // trimmed dashes are a pattern for one length
      return true;
    }
    this.syncDash();
    return true;
  }

  /** strokeStart / strokeEnd / strokeDasharray / strokeDashoffset → the shape's dash attributes. */
  private syncDash(): void {
    const p = this.shapeNode!;
    const start = Math.min(1, Math.max(0, Number(this.attrs.get('strokeStart') ?? 0)));
    const end = Math.min(1, Math.max(0, Number(this.attrs.get('strokeEnd') ?? 1)));
    const dash = parseDash(this.attrs.get('strokeDasharray')), offset = Number(this.attrs.get('strokeDashoffset') ?? 0);
    const trimmed = start > 0 || end < 1;
    if (!trimmed) {
      put(p, 'pathLength', null);
      put(p, 'stroke-dasharray', dash.length > 0 ? dash.join(' ') : null);
      put(p, 'stroke-dashoffset', this.attrs.has('strokeDashoffset') ? String(offset) : null);
      return;
    }
    if (end <= start) { put(p, 'pathLength', '1'); put(p, 'stroke-dasharray', '0 2'); put(p, 'stroke-dashoffset', '0'); return; }
    const total = dash.length > 0 && p.getTotalLength ? p.getTotalLength() : 0;
    if (dash.length === 0 || !(total > 0)) {
      // pathLength 1, one dash of (end − start) and a gap that covers the rest, shifted back by start
      put(p, 'pathLength', '1'); put(p, 'stroke-dasharray', (end - start) + ' 2'); put(p, 'stroke-dashoffset', String(-start));
      return;
    }
    // Trim and dashes together: the dashes that fall in [start, end] of the real length, as one explicit pattern from the path start
    put(p, 'pathLength', null); put(p, 'stroke-dashoffset', null);
    put(p, 'stroke-dasharray', composeDash(dash, offset, start * total, end * total, total).join(' '));
  }

  /** A transparent copy of the path, stroke-width + 2 × slop, that takes pointer events on its stroke (`<Path>` only). */
  private syncSlop(): void {
    const shape = this.shapeNode;
    if (shape === null || !this.attrs.has('d') && !this.slop) return;
    const slop = Number(this.attrs.get('hitSlop') ?? 0);
    if (!(slop > 0)) { if (this.slop) { this.slop.setAttribute('d', ''); this.slop.style['display'] = 'none'; } return; }
    if (!this.slop) { this.slop = this.doc.createElementNS(SVG, 'path'); this.paintNode.insertBefore(this.slop, null); }
    const s = this.slop;
    s.style['display'] = '';
    s.setAttribute('d', this.attrs.get('d') ?? '');
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'transparent'); s.setAttribute('pointer-events', 'stroke');
    s.setAttribute('stroke-width', String(Number(this.attrs.get('strokeWidth') ?? 1) + 2 * slop));
  }

  /** Drops the definitions this element holds (the element is removed). */
  dispose(): void { for (const id of this.held.values()) this.defs.release(id); this.held.clear(); }
}

/** `<Path>` (standalone): an `<svg>` with one `<path>`. */
export class WebPath {
  readonly path: SvgNode;
  private readonly vector: VectorAttrs;
  constructor(readonly svg: SvgNode, doc: SvgDocument, defs: WebDefs) {
    this.path = doc.createElementNS(SVG, 'path');
    svg.insertBefore(this.path, null);
    svg.style['overflow'] = 'visible';
    this.vector = new VectorAttrs(svg, this.path, doc, defs);
  }
  static create(doc: SvgDocument, defs: WebDefs = WebDefs.of(doc)): WebPath { return new WebPath(doc.createElementNS(SVG, 'svg'), doc, defs); }
  /** A `<Path>` attribute; false when it is not one of them (the host handles it). */
  set(name: string, value: string | null): boolean {
    if (name === 'viewBox' || name === 'preserveAspectRatio') { setViewBox(this.svg, name, value); return true; }
    // the paint, clip and slop go on the <svg>; a standalone <Path>'s transform moves the path inside its box
    return this.vector.set(name, value);
  }
  dispose(): void { this.vector.dispose(); }
}

/** viewBox / preserveAspectRatio on an inline `<svg>`. Without a size class the box takes the viewBox size (native: the natural size);
 *  CSS width / height win over these attributes. */
function setViewBox(svg: SvgNode, name: string, value: string | null): void {
  if (name === 'preserveAspectRatio') { put(svg, 'preserveAspectRatio', value); return; }
  put(svg, 'viewBox', value);
  const vb = parseViewBox(value);
  put(svg, 'width', vb ? String(vb[2]) : null); put(svg, 'height', vb ? String(vb[3]) : null);
}

/** `<Svg>` (phase 2): an inline `<svg>`; its paint attributes are inherited by the shapes. */
export class WebSvg {
  private readonly vector: VectorAttrs;
  constructor(readonly svg: SvgNode, doc: SvgDocument, defs: WebDefs) {
    svg.style['overflow'] = 'visible';
    this.vector = new VectorAttrs(svg, null, doc, defs);
  }
  set(name: string, value: string | null): boolean {
    if (name === 'viewBox' || name === 'preserveAspectRatio') { setViewBox(this.svg, name, value); return true; }
    return this.vector.set(name, value);
  }
  dispose(): void { this.vector.dispose(); }
}

/** A shape in `<Svg>` (phase 2): the SVG element itself carries paint, geometry, transform and trim. */
export class WebShape {
  private readonly vector: VectorAttrs;
  constructor(readonly node: SvgNode, doc: SvgDocument, defs: WebDefs) { this.vector = new VectorAttrs(node, node, doc, defs); }
  static create(doc: SvgDocument, tag: string, defs: WebDefs): WebShape { return new WebShape(doc.createElementNS(SVG, tag), doc, defs); }
  set(name: string, value: string | null): boolean { return this.vector.set(name, value); }
  dispose(): void { this.vector.dispose(); }
}

/** CSS `clip-path` for an HTML element's `clipPath` (points from the border box), or '' to remove. */
export function cssClipPath(d: string | null, rule: string | null): string {
  if (d === null || d.trim() === '') return '';
  return 'path(' + (rule === 'evenodd' ? 'evenodd, ' : '') + JSON.stringify(d) + ')';
}

/** Dash pattern `dash` (shifted by `offset`) restricted to [a, b] of a path of length `total`, as an explicit on / off list from 0. */
export function composeDash(dash: readonly number[], offset: number, a: number, b: number, total: number): number[] {
  const pattern = dash.length % 2 === 1 ? [...dash, ...dash] : [...dash];
  const period = pattern.reduce((s, v) => s + v, 0);
  const on: [number, number][] = [];
  if (period > 0) {
    let pos = -(((offset % period) + period) % period), k = 0;
    while (pos < total) {
      const len = pattern[k % pattern.length]!;
      if (k % 2 === 0) { const x = Math.max(pos, a), y = Math.min(pos + len, b); if (y > x) on.push([x, y]); }
      pos += len; k++;
    }
  }
  const out: number[] = [];
  let cursor = 0;
  if (on.length === 0) return [0, total + 1];
  for (const [x, y] of on) {
    // a leading zero-length dash keeps the on / off phase when the first dash does not start at 0
    if (out.length === 0) { out.push(0, x); } else out.push(x - cursor);
    out.push(y - x);
    cursor = y;
  }
  out.push(total - cursor + 1);
  return out;
}
