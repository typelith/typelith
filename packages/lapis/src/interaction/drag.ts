import { motionState } from '#values-backend';
/**
 * Compositor drag / pinch bindings and shared release / constraint math.
 *
 * - Native: the compositor recognizes the gesture (BindGesture): it starts optimistically from its own hit test, writes the values in
 *   the frame that carries the pointer sample (0 frames behind the finger) and runs the release spring / inertia / snapping itself.
 *   TS only gets the start and the end (`onStart` / `onEnd` with unified `DragState`); the UI thread can veto a press it hit differently.
 * - Hosts without a compositor (Web, the testing host) return `null` from `bindDrag` / `bindPinch` and run through `GestureHub` in `gestures.ts`.
 */
import { untracked } from '../signals/index.js';
import type { DragState } from './gestures.js';
import type { PointerType } from '../dom/dom-types.js';
import type { MotionValue, TransitionSpec } from '../motion/values.js';

export interface DragConstraints { left?: number | undefined; right?: number | undefined; top?: number | undefined; bottom?: number | undefined }
/** Compositor drag options for `drag()` (`gestures.ts`). */
export interface DragSpec {
  /** Share the vertical displacement with a nested native scroll view. */
  drawer?: boolean | undefined;
  x?: MotionValue | undefined; y?: MotionValue | undefined;
  /** Restrict to one axis (`axis: 'x'`). */
  axis?: 'x' | 'y' | undefined;
  /** Pixels relative to the layout position. */
  constraints?: DragConstraints | undefined;
  /** 0–1: how far past a constraint the element follows (default 0.5); false: a hard edge. */
  elastic?: number | false | undefined;
  /** Inertia after release (default true). */
  momentum?: boolean | undefined;
  /** Snap points on the dragged axis (both axes snap independently when dragging freely). */
  snapTo?: readonly number[] | undefined;
  snapToOrigin?: boolean | undefined;
  /** Release spring (`stiffness` / `damping` / `mass`) and inertia (`timeConstant`, ms). */
  transition?: TransitionSpec | undefined;
  directionLock?: boolean | undefined;
  /** Recognition distance in logical px. Defaults to 8 when driving MotionValues or touch, 3 for mouse / pen callbacks. */
  threshold?: number | undefined;
  /** false: the gesture is disarmed (start it with nothing; re-enable by setting it back). */
  listener?: boolean | undefined;
  onStart?: ((state: DragState) => void) | undefined;
  onEnd?: ((state: DragState) => void) | undefined;
}
/** Two-finger compositor pinch / rotate (`pinch({ scale, rotate, min, max })`). */
export interface PinchSpec { scale?: MotionValue | undefined; rotate?: MotionValue | undefined; min?: number | undefined; max?: number | undefined }

/** What a host gives a compositor gesture binding (`bind` returns `false` without a compositor). */
export interface GestureOps {
  /** kind 1 drag / 2 pinch; vx = vy = 0 removes that kind. params: threshold, elastic, minX, maxX, minY, maxY, minScale, maxScale, friction, stiffness, damping, mass. */
  bind(kind: number, flags: number, vx: number, vy: number, params: number[], snaps: number[]): boolean;
  readonly node: unknown;
  /** A plain function (it is stored and called without a receiver, TSS1057). */
  readonly local?: ((clientX: number, clientY: number) => { readonly x: number; readonly y: number }) | undefined;
}

// GestureFlag in crates/lapis/src/wire.rs
export const GestureFlag = { AxisX: 1, AxisY: 2, DirectionLock: 4, Momentum: 8, SnapToOrigin: 16, Elastic: 32, Disarmed: 64, Drawer: 128, HapticOnStart: 256 } as const;
const DEFAULT_THRESHOLD = 8;
const DEFAULT_ELASTIC = 0.5;
/** Same as gesture.rs DEFAULT_RELEASE and anim.rs DECAY_FRICTION / DECAY_REST_SPEED. */
const RELEASE = { stiffness: 400, damping: 40, mass: 1 };
const FRICTION = 0.135;
const REST_SPEED = 5;

function num(v: number | undefined, d: number): number { return v === undefined || v !== v ? d : v; }
function friction(spec: TransitionSpec | undefined): number {
  const tc = spec?.timeConstant;
  return tc !== undefined && tc > 0 ? Math.exp(-1000 / tc) : FRICTION;
}

/** The compositor parameters of a drag (see GestureOps.bind). */
export function dragFlags(spec: DragSpec): number {
  let flags = spec.axis === 'x' ? GestureFlag.AxisX : spec.axis === 'y' ? GestureFlag.AxisY : 0;
  if (spec.drawer === true) flags |= GestureFlag.Drawer;
  if (spec.directionLock === true) flags |= GestureFlag.DirectionLock;
  if (spec.momentum !== false) flags |= GestureFlag.Momentum;
  if (spec.snapToOrigin === true) flags |= GestureFlag.SnapToOrigin;
  if (spec.elastic !== false) flags |= GestureFlag.Elastic;
  if (spec.listener === false) flags |= GestureFlag.Disarmed;
  return flags;
}
export function dragParams(spec: DragSpec): number[] {
  const c = spec.constraints;
  const t = spec.transition;
  const elastic = spec.elastic === false ? 0 : Math.max(0, Math.min(1, num(spec.elastic === undefined ? undefined : spec.elastic, DEFAULT_ELASTIC)));
  return [num(spec.threshold, DEFAULT_THRESHOLD), elastic, num(c?.left, NaN), num(c?.right, NaN), num(c?.top, NaN), num(c?.bottom, NaN), NaN, NaN,
    t?.timeConstant !== undefined ? friction(t) : 0, num(t?.stiffness, RELEASE.stiffness), num(t?.damping, RELEASE.damping), num(t?.mass, RELEASE.mass)];
}

/** Where a released axis goes (same rules as gesture.rs Binding::plan): kind 0 rest, 1 spring to target, 2 decay. */
export interface ReleasePlan { readonly kind: number; readonly target: number; readonly velocity: number }
export function decayRest(x0: number, v0: number, f: number, restSpeed: number): number {
  const s = v0 < 0 ? -restSpeed : restSpeed;
  return x0 + (s - v0) / Math.log(f);
}
export function releasePlan(flags: number, lo: number, hi: number, snaps: readonly number[], f: number, v: number, vel: number): ReleasePlan {
  const lower = lo !== lo ? -Infinity : lo, upper = hi !== hi ? Infinity : hi;
  const momentum = (flags & GestureFlag.Momentum) !== 0 && Math.abs(vel) > REST_SPEED;
  if ((flags & GestureFlag.SnapToOrigin) !== 0) return { kind: 1, target: 0, velocity: vel };
  if (snaps.length > 0) {
    const projected = momentum ? decayRest(v, vel, f, REST_SPEED) : v;
    const p = Math.min(Math.max(projected, lower), upper);
    let best = snaps[0]!;
    for (let i = 1; i < snaps.length; i++) if (Math.abs(snaps[i]! - p) < Math.abs(best - p)) best = snaps[i]!;
    return { kind: 1, target: best, velocity: vel };
  }
  if (v < lower || v > upper) return { kind: 1, target: v < lower ? lower : upper, velocity: vel };
  if (momentum) {
    const rest = decayRest(v, vel, f, REST_SPEED);
    if (rest < lower) return { kind: 1, target: lower, velocity: vel };
    if (rest > upper) return { kind: 1, target: upper, velocity: vel };
    return { kind: 2, target: rest, velocity: vel };
  }
  return { kind: 0, target: v, velocity: 0 };
}
/** The drag-time constraint (gesture.rs Binding::constrain): past an edge the element follows by `elastic`. */
export function constrain(raw: number, lo: number, hi: number, elastic: number): number {
  if (lo === lo && raw < lo) return lo + (raw - lo) * elastic;
  if (hi === hi && raw > hi) return hi + (raw - hi) * elastic;
  return raw;
}

// ───────── native: start / end events from the compositor ─────────

export class GestureEntry {
  drag: DragSpec | null = null;
  pinch: PinchSpec | null = null;
  local: ((clientX: number, clientY: number) => { readonly x: number; readonly y: number }) | undefined = undefined;
  ox = 0;
  oy = 0;
}
function entry(node: unknown): GestureEntry {
  let e = motionState().gestures.get(node);
  if (e === undefined) { e = new GestureEntry(); motionState().gestures.set(node, e); }
  return e;
}
function drop(node: unknown): void {
  const e = motionState().gestures.get(node);
  if (e !== undefined && e.drag === null && e.pinch === null) motionState().gestures.delete(node);
}
/** The host nodes with compositor gestures (the UI thread checks its own hit test against them on a press). */
export function nativeGestureNodes(): unknown[] { return Array.from(motionState().gestures.keys()); }

function compositorState(
  e: GestureEntry,
  dx: number,
  dy: number,
  vxPxPerMs: number,
  vyPxPerMs: number,
  px: number,
  py: number,
  first: boolean,
  last: boolean,
  canceled: boolean,
  pointer: Pointer,
): DragState {
  const loc = e.local !== undefined ? e.local(px, py) : { x: px, y: py };
  return {
    clientX: px,
    clientY: py,
    offsetX: loc.x,
    offsetY: loc.y,
    startX: loc.x - dx,
    startY: loc.y - dy,
    dx,
    dy,
    deltaX: first ? dx : 0,
    deltaY: first ? dy : 0,
    vx: vxPxPerMs,
    vy: vyPxPerMs,
    pointerId: pointer.id,
    pointerType: pointer.type,
    first,
    last,
    canceled,
    event: undefined,
  };
}

/** The pointer driving a compositor gesture (its real id and type, not a fixed mouse). */
export interface Pointer { readonly id: number; readonly type: PointerType }

/**
 * The host's GestureStart (8) / GestureEnd (9): frame = GestureKind (+256 when vetoed or cancelled); start a / b = the values when the
 * gesture started, end a / b = the release velocity in px / s. (px, py) is the pointer.
 */
export function dispatchGestureEvent(node: unknown, kind: number, frame: number, a: number, b: number, px: number, py: number, pointer: Pointer): void {
  const e = motionState().gestures.get(node);
  if (e === undefined || (frame & 255) !== 1 || e.drag === null) return;
  const d = e.drag;
  if (kind === 8) {
    e.ox = a; e.oy = b;
    const dx = d.x !== undefined ? d.x.get() - a : 0, dy = d.y !== undefined ? d.y.get() - b : 0;
    const fn = d.onStart;
    if (fn !== undefined) untracked(() => fn(compositorState(e, dx, dy, 0, 0, px, py, true, false, false, pointer)));
  } else if (kind === 9) {
    const canceled = (frame & 256) !== 0;
    const dx = d.x !== undefined ? d.x.get() - e.ox : 0, dy = d.y !== undefined ? d.y.get() - e.oy : 0;
    const vx = canceled ? 0 : a / 1000, vy = canceled ? 0 : b / 1000;
    const fn = d.onEnd;
    if (fn !== undefined) untracked(() => fn(compositorState(e, dx, dy, vx, vy, px, py, false, true, canceled, pointer)));
  }
}

function vidOf(v: MotionValue | undefined): number { return v === undefined ? 0 : v.vid; }

/** Bind a compositor drag. `drag()` has checked the options. Returns the unbind function, or `null` when the host has no compositor. */
export function bindDrag(spec: DragSpec, ops: GestureOps): (() => void) | null {
  const vx = vidOf(spec.x), vy = vidOf(spec.y);
  const native = (spec.x === undefined || vx !== 0) && (spec.y === undefined || vy !== 0);
  if (!native) return null;
  const flags = dragFlags(spec), params = dragParams(spec), snaps = Array.from(spec.snapTo ?? []);
  if (motionState().gestures.get(ops.node)?.drag) throw new Error('lapis: an element takes one compositor drag(): give it one with both x and y');
  if (!ops.bind(1, flags, vx, vy, params, snaps)) return null;
  const rec = entry(ops.node);
  rec.drag = spec;
  rec.local = ops.local;
  return () => {
    ops.bind(1, flags, 0, 0, [], []);
    const cur = motionState().gestures.get(ops.node);
    if (cur !== undefined) cur.drag = null;
    drop(ops.node);
  };
}

/** Bind a compositor two-finger pinch. `pinch()` has checked the options. Returns the unbind function, or `null` when the host has no compositor. */
export function bindPinch(spec: PinchSpec, ops: GestureOps): (() => void) | null {
  const vs = vidOf(spec.scale), vr = vidOf(spec.rotate);
  const native = (spec.scale === undefined || vs !== 0) && (spec.rotate === undefined || vr !== 0);
  if (!native) return null;
  const params = [NaN, 0, NaN, NaN, NaN, NaN, num(spec.min, NaN), num(spec.max, NaN), 0, RELEASE.stiffness, RELEASE.damping, RELEASE.mass];
  if (!ops.bind(2, 0, vs, vr, params, [])) return null;
  const rec = entry(ops.node);
  rec.pinch = spec;
  rec.local = ops.local;
  return () => {
    ops.bind(2, 0, 0, 0, [], []);
    const cur = motionState().gestures.get(ops.node);
    if (cur !== undefined) cur.pinch = null;
    drop(ops.node);
  };
}
