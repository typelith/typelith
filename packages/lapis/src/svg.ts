/** `@lapisui/core/svg`: hand-written `<Svg>` shape trees and gradient values.
 *
 *  `<Svg>` is a layout leaf (sized like `<Path>`: viewBox, preserveAspectRatio); its children are **shapes** that take no part in flex
 *  layout — `Path`, `Circle`, `Ellipse`, `Rect`, `Line`, `Polyline`, `Polygon` and `G` (grouping, `transform`, inherited fill / stroke).
 *  On native every shape is one compositor group, so events, hit testing, animation and Presence work per shape; on the Web they are
 *  `<svg>` children made with `createElementNS`. SVG *files* (`<Svg src>`) are not here.
 *
 *  Gradients are values: `linearGradient({ … })` / `radialGradient({ … })` return an immutable {@link Gradient} usable as `fill` / `stroke`
 *  on `<Path>`, `<Svg>` and the shapes. */
import { ElementView } from './runtime/runtime.js';
import type { ElementProps, Place } from './runtime/runtime.js';
import type { BaseProps, Child } from './types.js';
import type { PathElement } from './dom/dom-types.js';
import type { SvgShapeKind } from './host/protocol/contract.js';
import { Gradient, PathView, bindAttr, bindClip, bindVectorAttrs, markSvgParent, transformText } from './graphics/path.js';
import type { PathProps, ShapeClip, TransformObject, VectorPaintProps } from './graphics/path.js';
import { parseColor } from './styling/color.js';
import { GRADIENT_PREFIX } from './graphics/path-attrs.js';

export { Gradient, transformText } from './graphics/path.js';
export type { TransformObject } from './graphics/path.js';
export { shapeD, parseTransform } from './graphics/path-attrs.js';

/** Props every shape and `<G>` takes: paint, stroke, trim, `transform` and a clip path (in the parent's user units). */
export interface ShapeProps extends BaseProps<PathElement>, VectorPaintProps, ShapeClip {}

export interface SvgProps extends BaseProps<PathElement>, VectorPaintProps {
  /** User coordinates → the box: `"minX minY width height"` or a tuple. Without it, user units are points. */
  viewBox?: string | readonly [number, number, number, number] | undefined;
  /** As SVG (default `xMidYMid meet`). */
  preserveAspectRatio?: string | undefined;
}
export interface GProps extends ShapeProps {}
export interface CircleProps extends ShapeProps { cx?: number | undefined; cy?: number | undefined; r?: number | undefined }
export interface EllipseProps extends ShapeProps { cx?: number | undefined; cy?: number | undefined; rx?: number | undefined; ry?: number | undefined }
export interface RectProps extends ShapeProps {
  x?: number | undefined; y?: number | undefined; width?: number | undefined; height?: number | undefined; rx?: number | undefined; ry?: number | undefined;
}
export interface LineProps extends ShapeProps { x1?: number | undefined; y1?: number | undefined; x2?: number | undefined; y2?: number | undefined }
export interface PolyProps extends ShapeProps { points?: readonly number[] | string | undefined }

function numAttr(v: number | undefined): string | null { return v === undefined ? null : String(v); }

class SvgView extends ElementView {
  constructor(readonly svgProps: SvgProps) { super('svg', svgProps as ElementProps); }
  protected override bindExtra<N>(node: N, place: Place<N>): void {
    const p = this.svgProps;
    markSvgParent(node, place.host);
    bindAttr(node, place, 'viewBox', () => { const v = p.viewBox; return v === undefined ? null : typeof v === 'string' ? v : v.join(' '); });
    bindAttr(node, place, 'preserveAspectRatio', () => p.preserveAspectRatio ?? null);
    bindVectorAttrs(p, node, place);
  }
}

/** A geometry attribute of a shape: its name and a reader (null = not set). */
type Geometry = readonly (readonly [string, () => string | null])[];

class ShapeView extends ElementView {
  constructor(kind: SvgShapeKind, readonly shapeProps: ShapeProps, private readonly geometry: Geometry) { super(kind, shapeProps as ElementProps); }
  protected override bindExtra<N>(node: N, place: Place<N>): void {
    const p = this.shapeProps;
    if (this.kind === 'svg:g') markSvgParent(node, place.host);
    for (const [name, read] of this.geometry) bindAttr(node, place, name, read);
    bindAttr(node, place, 'transform', () => { const t: string | TransformObject | undefined = p.transform; return t === undefined ? null : transformText(t); });
    bindVectorAttrs(p, node, place);
    bindClip(p, node, place);
  }
}
function points(v: readonly number[] | string | undefined): string | null { return v === undefined ? null : typeof v === 'string' ? v : v.join(' '); }

/** `<Svg viewBox="0 0 120 120" class="w-28 h-28">…shapes…</Svg>` */
export function Svg(props: SvgProps): Child { return new SvgView(props); }
/** A group: `transform`, inherited fill / stroke / strokeWidth / linecap / linejoin / fillRule, `clipPath`, `style={{ opacity }}`. */
export function G(props: GProps): Child { return new ShapeView('svg:g', props, []); }
export function Circle(p: CircleProps): Child {
  return new ShapeView('svg:circle', p, [['cx', () => numAttr(p.cx)], ['cy', () => numAttr(p.cy)], ['r', () => numAttr(p.r)]]);
}
export function Ellipse(p: EllipseProps): Child {
  return new ShapeView('svg:ellipse', p, [['cx', () => numAttr(p.cx)], ['cy', () => numAttr(p.cy)], ['rx', () => numAttr(p.rx)], ['ry', () => numAttr(p.ry)]]);
}
export function Rect(p: RectProps): Child {
  return new ShapeView('svg:rect', p, [['x', () => numAttr(p.x)], ['y', () => numAttr(p.y)], ['width', () => numAttr(p.width)], ['height', () => numAttr(p.height)],
    ['rx', () => numAttr(p.rx)], ['ry', () => numAttr(p.ry)]]);
}
export function Line(p: LineProps): Child {
  return new ShapeView('svg:line', p, [['x1', () => numAttr(p.x1)], ['y1', () => numAttr(p.y1)], ['x2', () => numAttr(p.x2)], ['y2', () => numAttr(p.y2)]]);
}
export function Polyline(p: PolyProps): Child { return new ShapeView('svg:polyline', p, [['points', () => points(p.points)]]); }
export function Polygon(p: PolyProps): Child { return new ShapeView('svg:polygon', p, [['points', () => points(p.points)]]); }
/** The same `<Path>` as `@lapisui/core`: inside `<Svg>` / `<G>` its coordinates are the parent's user units. */
export function Path(props: PathProps): Child { return new PathView(props); }

// ───────── gradients ─────────

/** A color stop: [offset 0..1, color (`#rrggbb[aa]`, `rgb()`, black / white / transparent)]. Up to 16 stops; interpolated in premultiplied sRGB. */
export type GradientStop = readonly [number, string];
export interface GradientCommon {
  stops: readonly GradientStop[];
  /** Default `objectBoundingBox` (as SVG): coordinates are fractions of the painted path's bounding box. */
  units?: 'objectBoundingBox' | 'userSpaceOnUse' | undefined;
  spread?: 'pad' | 'reflect' | 'repeat' | undefined;
}
export interface LinearGradientSpec extends GradientCommon { x1?: number; y1?: number; x2?: number; y2?: number }
export interface RadialGradientSpec extends GradientCommon { cx?: number; cy?: number; r?: number; fx?: number; fy?: number }

function gradient(kind: number, c: GradientCommon, p: readonly number[]): Gradient {
  if (c.stops.length > 16) throw new Error('lapis: a gradient has at most 16 stops');
  const units = c.units === 'userSpaceOnUse' ? 0 : 1;
  const spread = c.spread === 'reflect' ? 1 : c.spread === 'repeat' ? 2 : 0;
  let text = GRADIENT_PREFIX + kind + ' ' + units + ' ' + spread;
  for (const v of p) text += ' ' + v;
  text += ' ' + c.stops.length;
  for (const [offset, color] of c.stops) {
    const rgba = parseColor(color);
    if (rgba < 0) throw new Error('lapis: gradient stop color ' + JSON.stringify(color) + ' is not a color (use #rrggbb[aa] or rgb(); theme colors are not supported in gradients yet)');
    text += ' ' + offset + ' ' + (rgba >>> 0);
  }
  return new Gradient(text);
}

/** `linearGradient({ x1: 0, y1: 0, x2: 0, y2: 1, stops: [[0, '#f97316cc'], [1, '#f9731600']] })` (defaults: left to right). */
export function linearGradient(s: LinearGradientSpec): Gradient {
  return gradient(1, s, [s.x1 ?? 0, s.y1 ?? 0, s.x2 ?? 1, s.y2 ?? 0, 0, 0]);
}
/** `radialGradient({ cx: 0.5, cy: 0.5, r: 0.5, fx?, fy?, stops })` (the focal point defaults to the center; focal radius 0). */
export function radialGradient(s: RadialGradientSpec): Gradient {
  const cx = s.cx ?? 0.5, cy = s.cy ?? 0.5;
  return gradient(2, s, [cx, cy, s.r ?? 0.5, s.fx ?? cx, s.fy ?? cy, 0]);
}
