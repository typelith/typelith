/** `<Path>`: a layout leaf that draws one SVG path. Native: the Rust UI thread parses `d`
 *  and the compositor tessellates and rasterizes it (trim animated on the compositor thread when bound to a MotionValue); Web: an inline
 *  `<svg><path>`. Prop names follow SVG / React; `strokeStart` / `strokeEnd` are the only extension (trim, like SwiftUI's `.trim`). */
import { effect, defer } from '../signals/index.js';
import { ElementView } from '../runtime/runtime.js';
import type { ElementProps, Place } from '../runtime/runtime.js';
import type { BaseProps, Child } from '../types.js';
import type { PathElement } from '../dom/dom-types.js';
import { bindStyle, isMotionValue } from '../motion/values.js';
import type { MotionValue } from '../motion/values.js';
import type { ElementKind } from '../host/protocol/contract.js';

/** A gradient value: immutable, compared by content. `toString()` is the form hosts receive as the `fill` / `stroke`
 *  attribute (`lapis-gradient:` and the GradientRec numbers, path-attrs.ts parseGradient). Made by `linearGradient` / `radialGradient`. */
export class Gradient {
  constructor(private readonly text: string) {}
  toString(): string { return this.text; }
}

/** A trim / dash offset value: a number, or a MotionValue (native: bound to the compositor channel, animated without the UI thread). */
export type PathNumber = number | MotionValue;

/** A shape's clip: path data or a path builder in the shape's user units (`<Path>` outside `<Svg>`: points from its box). */
export interface ShapeClip {
  clipPath?: string | { toString(): string } | undefined;
  clipRule?: 'nonzero' | 'evenodd' | undefined;
}
/** A shape's clipPath / clipRule attributes (other elements clip through `style`). */
export function bindClip<N>(p: ShapeClip, node: N, place: Place<N>): void {
  bindAttr(node, place, 'clipPath', () => { const c = p.clipPath; return c === undefined ? null : String(c); });
  bindAttr(node, place, 'clipRule', () => p.clipRule ?? null);
}
export interface PathProps extends BaseProps<PathElement>, ShapeClip {
  /** SVG path data (M L H V C S Q T A Z, both cases), or a {@link PathBuilder}. */
  d?: string | PathBuilder | undefined;
  /** User coordinates → the box: `"minX minY width height"` or a tuple. Without it, user units are points. */
  viewBox?: string | readonly [number, number, number, number] | undefined;
  /** As SVG: `none` or `<xMin|xMid|xMax><YMin|YMid|YMax> [meet|slice]` (default `xMidYMid meet`). */
  preserveAspectRatio?: string | undefined;
  /** A color (`#rrggbb[aa]`, `rgb()`), `none`, `currentColor` or a gradient (`linearGradient(…)`). Default black (as SVG).
   *  Classes `fill-*` win over it. */
  fill?: string | Gradient | undefined;
  fillRule?: 'nonzero' | 'evenodd' | undefined;
  fillOpacity?: number | undefined;
  /** As `fill`; default `none`. Classes `stroke-*` win over it. */
  stroke?: string | Gradient | undefined;
  /** User units (points with `vectorEffect="non-scaling-stroke"`); default 1. Classes `stroke-N` win over it. */
  strokeWidth?: number | undefined;
  strokeOpacity?: number | undefined;
  strokeLinecap?: 'butt' | 'round' | 'square' | undefined;
  strokeLinejoin?: 'miter' | 'round' | 'bevel' | undefined;
  strokeMiterlimit?: number | undefined;
  /** Dash lengths in user units; an odd count repeats (as SVG). */
  strokeDasharray?: readonly number[] | string | undefined;
  strokeDashoffset?: PathNumber | undefined;
  /** Lapis extension: draw only [strokeStart, strokeEnd] of the arc length, normalized to 0..1 (default 0 / 1). */
  strokeStart?: PathNumber | undefined;
  strokeEnd?: PathNumber | undefined;
  vectorEffect?: 'none' | 'non-scaling-stroke' | undefined;
  /** Which part takes pointer events: default `painted` (fill if filled, stroke if stroked). */
  hitTest?: 'painted' | 'fill' | 'stroke' | 'bounds' | 'none' | undefined;
  /** Extra stroke hit width in points (thin lines on touch screens). */
  hitSlop?: number | undefined;
  /** Inside `<Svg>` / `<G>` (phase 2): an SVG transform list or `{ translate, rotate, scale, origin }`, in the parent's user units. */
  transform?: string | TransformObject | undefined;
}

/** The path attributes a host receives through `setAttribute` (names as the props). */
export const PATH_ATTRIBUTES = ['d', 'viewBox', 'preserveAspectRatio', 'fill', 'fillRule', 'fillOpacity', 'stroke', 'strokeWidth', 'strokeOpacity',
  'strokeLinecap', 'strokeLinejoin', 'strokeMiterlimit', 'strokeDasharray', 'strokeDashoffset', 'strokeStart', 'strokeEnd', 'vectorEffect',
  'hitTest', 'hitSlop', 'transform'] as const;
export type PathAttribute = typeof PATH_ATTRIBUTES[number];
function str(v: string | undefined): string | null { return v === undefined ? null : v; }
function num(v: number | undefined): string | null { return v === undefined ? null : String(v); }

/** Nodes of `<Svg>` / `<G>` (any host): a `<Path>` mounted under one is an SVG shape (`svg:path`), not a standalone `<Path>`. */
const svgParents = new WeakMap<object, Set<unknown>>(); // by host: a node number means something in its window only
export function markSvgParent<N>(node: N, host: Place<N>['host']): void {
  let nodes = svgParents.get(host); if (nodes === undefined) svgParents.set(host, nodes = new Set());
  const own = nodes; own.add(node); defer(() => { own.delete(node); });
}
export function inSvg<N>(place: Place<N>): boolean { return svgParents.get(place.host)?.has(place.parent) === true; }

/** The paint, stroke and trim attributes shared by `<Path>`, `<Svg>` and the shapes (as SVG presentation attributes). */
export type VectorPaintProps = Omit<PathProps, 'd' | 'viewBox' | 'preserveAspectRatio' | keyof BaseProps<PathElement>>;

/** Binds the paint / stroke / trim attributes of `p` on `node` (shared by PathView and the `<Svg>` views in svg.ts). */
export function bindVectorAttrs<N>(p: VectorPaintProps, node: N, place: Place<N>): void {
  {
    const attr = (name: string, read: () => string | null): void => {
      let previous: string | null = null;
      effect(() => {
        const value = read();
        if (value !== previous) { previous = value; place.host.setAttribute(node, name, value); }
      });
    };
    // A trim / dash offset number, or a MotionValue (the compositor channel follows it on native; other hosts get the attribute written)
    const trim = (name: string, read: () => PathNumber | undefined): void => {
      let previous: string | null = null;
      effect(() => {
        const v = read();
        if (isMotionValue(v)) {
          previous = null; const host = place.host;
          defer(bindStyle(name, v, x => host.setAttribute(node, name, x === undefined ? null : String(x)), (prop, vid) => host.bindValue(node, prop, vid)));
          return;
        }
        const value = v === undefined ? null : String(v);
        if (value !== previous) { previous = value; place.host.setAttribute(node, name, value); }
      });
    };
    attr('fill', () => paintText(p.fill)); attr('fillRule', () => str(p.fillRule)); attr('fillOpacity', () => num(p.fillOpacity));
    attr('stroke', () => paintText(p.stroke)); attr('strokeWidth', () => num(p.strokeWidth)); attr('strokeOpacity', () => num(p.strokeOpacity));
    attr('strokeLinecap', () => str(p.strokeLinecap)); attr('strokeLinejoin', () => str(p.strokeLinejoin)); attr('strokeMiterlimit', () => num(p.strokeMiterlimit));
    attr('strokeDasharray', () => { const v = p.strokeDasharray; return v === undefined ? null : typeof v === 'string' ? v : v.join(' '); });
    trim('strokeDashoffset', () => p.strokeDashoffset); trim('strokeStart', () => p.strokeStart); trim('strokeEnd', () => p.strokeEnd);
    attr('vectorEffect', () => str(p.vectorEffect)); attr('hitTest', () => str(p.hitTest)); attr('hitSlop', () => num(p.hitSlop));
  }
}
function paintText(v: string | Gradient | undefined): string | null { return v === undefined ? null : typeof v === 'string' ? v : v.toString(); }

/** Binds one string attribute (null = not set). */
export function bindAttr<N>(node: N, place: Place<N>, name: string, read: () => string | null): void {
  let previous: string | null = null;
  effect(() => {
    const value = read();
    if (value !== previous) { previous = value; place.host.setAttribute(node, name, value); }
  });
}

export class PathView extends ElementView {
  constructor(readonly pathProps: PathProps) { super('path', pathProps as ElementProps); }
  /** Inside `<Svg>` / `<G>` a `<Path>` is a shape: its coordinates are the parent's user units. */
  protected override kindAt<N>(place: Place<N>): ElementKind { return inSvg(place) ? 'svg:path' : 'path'; }
  protected override bindExtra<N>(node: N, place: Place<N>): void {
    const p = this.pathProps;
    bindAttr(node, place, 'd', () => { const d = p.d; return d === undefined ? null : typeof d === 'string' ? d : d.toString(); });
    bindAttr(node, place, 'viewBox', () => { const v = p.viewBox; return v === undefined ? null : typeof v === 'string' ? v : v.join(' '); });
    bindAttr(node, place, 'preserveAspectRatio', () => str(p.preserveAspectRatio));
    bindAttr(node, place, 'transform', () => { const t = p.transform; return t === undefined ? null : transformText(t); });
    bindVectorAttrs(p, node, place);
    bindClip(p, node, place);
  }
}

/** `transform` as an object: translate, then rotate (degrees) and scale about `origin` (user units; default 0 0). */
export interface TransformObject { translate?: readonly [number, number] | number; rotate?: number; scale?: readonly [number, number] | number; origin?: readonly [number, number] }
/** A `transform` value as SVG transform-list text. */
export function transformText(t: string | TransformObject): string {
  if (typeof t === 'string') return t;
  const o = t.origin ?? [0, 0];
  const tr = t.translate === undefined ? [0, 0] : typeof t.translate === 'number' ? [t.translate, 0] : t.translate;
  const sc = t.scale === undefined ? [1, 1] : typeof t.scale === 'number' ? [t.scale, t.scale] : t.scale;
  let out = 'translate(' + (tr[0]! + o[0]) + ' ' + (tr[1]! + o[1]) + ')';
  if (t.rotate !== undefined && t.rotate !== 0) out += ' rotate(' + t.rotate + ')';
  if (sc[0] !== 1 || sc[1] !== 1) out += ' scale(' + sc[0] + ' ' + sc[1] + ')';
  if (o[0] !== 0 || o[1] !== 0) out += ' translate(' + (-o[0]) + ' ' + (-o[1]) + ')';
  return out;
}

/** `<Path d="…" class="stroke-primary" strokeWidth={8} strokeEnd={progress} />` */
export function Path(props: PathProps): Child { return new PathView(props); }

/** Builds path data without string concatenation: `path().moveTo(0, 0).lineTo(10, 0).close()`; `toString()` is the `d` string. */
export class PathBuilder {
  private parts: string[] = [];
  moveTo(x: number, y: number): this { this.parts.push('M' + x + ' ' + y); return this; }
  lineTo(x: number, y: number): this { this.parts.push('L' + x + ' ' + y); return this; }
  quadTo(cx: number, cy: number, x: number, y: number): this { this.parts.push('Q' + cx + ' ' + cy + ' ' + x + ' ' + y); return this; }
  cubicTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): this { this.parts.push('C' + c1x + ' ' + c1y + ' ' + c2x + ' ' + c2y + ' ' + x + ' ' + y); return this; }
  /** SVG arc to (x, y). */
  arcTo(rx: number, ry: number, rotation: number, largeArc: boolean, sweep: boolean, x: number, y: number): this {
    this.parts.push('A' + rx + ' ' + ry + ' ' + rotation + ' ' + (largeArc ? 1 : 0) + ' ' + (sweep ? 1 : 0) + ' ' + x + ' ' + y); return this;
  }
  /** A full circle as two arcs, starting at the top and going clockwise (the usual progress ring). */
  circle(cx: number, cy: number, r: number): this {
    return this.moveTo(cx, cy - r).arcTo(r, r, 0, false, true, cx, cy + r).arcTo(r, r, 0, false, true, cx, cy - r).close();
  }
  close(): this { this.parts.push('Z'); return this; }
  toString(): string { return this.parts.join(''); }
}
export function path(): PathBuilder { return new PathBuilder(); }

export { parseViewBox, parseAspect, parseDash } from './path-attrs.js';
