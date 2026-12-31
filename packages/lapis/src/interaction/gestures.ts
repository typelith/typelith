import { defer, effect, untracked, Scope } from '../signals/index.js';
import { currentOwner } from '../signals/core.js';
import { guard } from '../runtime/callbacks.js';
import { leaving } from '../runtime/attachments.js';
import type { Element, Event, MouseEvent, PointerEvent, PointerType, WheelEvent } from '../dom/dom-types.js';
import type { Attachment } from '../runtime/attachments.js';
import type { UiEventName } from '../host/protocol/contract.js';
import type { MotionValue, TransitionSpec } from '../motion/values.js';
import type { DragSpec, GestureOps, PinchSpec } from './drag.js';
import { GestureFlag, bindDrag, bindPinch, constrain, dragFlags, dragParams, releasePlan } from './drag.js';
import { getElementBinding, isElementMounted } from '../runtime/runtime.js';

export interface DragState {
  /** Window coordinates of the active pointer. */
  readonly clientX: number;
  readonly clientY: number;
  /** Element-local coordinates relative to the element's border box. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** Element-local coordinates where the press started. */
  readonly startX: number;
  readonly startY: number;
  /** Cumulative displacement from the press start (`clientX - initialClientX`). */
  readonly dx: number;
  readonly dy: number;
  /** Step delta since the previous pointer sample. */
  readonly deltaX: number;
  readonly deltaY: number;
  /** Velocity in logical px / ms (`vx * 1000` is px / s). */
  readonly vx: number;
  readonly vy: number;
  readonly pointerId: number;
  readonly pointerType: PointerType;
  readonly first: boolean;
  readonly last: boolean;
  readonly canceled: boolean;
  /** Underlying pointer event on script hosts (`undefined` when recognized on the native compositor thread). */
  readonly event?: PointerEvent | undefined;
}

/**
 * A trackpad pinch sample in WebKit's GestureEvent shape (Safari's gesturestart / gesturechange / gestureend; the
 * native host dispatches the same three for the OS magnify / rotate gestures): `scale` and the clockwise `rotation` in
 * degrees are cumulative since gesturestart.
 */
export interface GestureEvent extends Event {
  readonly scale: number;
  readonly rotation: number;
  readonly clientX: number;
  readonly clientY: number;
  /** gestureend of an OS gesture the system cancelled (the native host; WebKit never cancels). */
  readonly canceled?: boolean | undefined;
}

export interface PinchState {
  /** Relative scale factor since pinch start (`1` at start). */
  readonly scale: number;
  /** Cumulative rotation in degrees since pinch start (`0` at start). */
  readonly angle: number;
  /** Element-local focal point (midpoint of two fingers, or cursor for trackpad pinch). */
  readonly originX: number;
  readonly originY: number;
  /** Window-space focal point. */
  readonly clientX: number;
  readonly clientY: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly canceled: boolean;
  readonly source: 'touch' | 'trackpad';
  readonly event: PointerEvent | WheelEvent | GestureEvent;
}

export interface DragOptions extends DragSpec {
  /** Restrict which pointer devices can start this drag (default: all primary pointers). */
  pointerTypes?: readonly PointerType[] | undefined;
  onMove?: ((state: DragState) => void) | undefined;
}

export interface SwipeOptions {
  direction?: 'left' | 'right' | 'up' | 'down' | undefined;
  /** Minimum travel in logical px (default 30). */
  minDistance?: number | undefined;
  /** Minimum release speed in px / ms (default 0.15 = 150 px/s). */
  minVelocity?: number | undefined;
  pointerTypes?: readonly PointerType[] | undefined;
  onSwipe: (state: DragState) => void;
}

export interface PinchOptions extends PinchSpec {
  /** Also recognize desktop trackpad pinch (`wheel` with `ctrlKey`, default true). */
  trackpad?: boolean | undefined;
  onStart?: ((state: PinchState) => void) | undefined;
  onMove?: ((state: PinchState) => void) | undefined;
  onEnd?: ((state: PinchState) => void) | undefined;
}

/** `press({...})`: recognised presses that are not an activation (`onClick` is the only activation event). */
export interface PressOptions {
  /** The host's dblclick: a double click, or a double tap. */
  onDoublePress?: ((event: PointerEvent | MouseEvent) => void) | undefined;
  /** 500 ms (`longPressMs`), cancelled by moving more than 8 px; once it fires, the pointer's pointerup and click are swallowed. */
  onLongPress?: ((event: PointerEvent) => void) | undefined;
  longPressMs?: number | undefined;
  pointerTypes?: readonly PointerType[] | undefined;
}

/** A long press of one recognizer: `menu` is contextMenu()'s (touch and pen only), otherwise press()'s. */
export class LongPress {
  readonly owner = currentOwner();
  constructor(
    readonly fire: (event: PointerEvent) => void,
    readonly ms: number,
    readonly menu: boolean,
    readonly pointerTypes: readonly PointerType[] | undefined = undefined,
  ) {}
}

/** `bindGesture` / `gestureCtl` / `node`: the host's compositor gestures (MountHost.bindGesture returns false without a compositor). */
export interface GestureBridge {
  listen(kind: UiEventName, fn: (e: Event) => void): void;
  now(): number;
  timer(fn: () => void, ms: number): number;
  cancel(id: number): void;
  bindGesture(kind: number, flags: number, vx: number, vy: number, params: number[], snaps: number[]): boolean;
  gestureCtl(action: number): void;
  /** Swallow the pointer's pointerup and click (MountHost.consumePointer). */
  consume(id: number): void;
  /** A long press may follow (MountHost.claimLongPress). */
  claimLongPress(): void;
  /** MountHost.afterInput. */
  afterInput(fn: () => void): void;
  readonly node: unknown;
}

const FRICTION = 0.135;
const REST_SPEED = 5;
const STALE_MS = 100;
const WHEEL_PINCH_END_MS = 140;

function acceptsDevice(allowed: readonly PointerType[] | undefined, type: PointerType): boolean {
  return allowed === undefined || allowed.includes(type);
}

function clampScale(v: number, min: number | undefined, max: number | undefined): number {
  const lo = min ?? 0;
  const hi = max ?? Infinity;
  return Math.min(Math.max(v, lo), hi);
}

/**
 * What a drag recognizer makes of the displacement since the press — the same rule as the compositor's
 * `drag_decision` (crates/lapis/src/gesture.rs), both checked against test/fixtures/gesture-cases.json. Below the threshold
 * (Euclidean) it waits; past it a single-axis drag needs that axis to dominate, otherwise the pointer sequence is not this
 * drag ('reject', final for the sequence); a free drag accepts. directionLock only locks a free drag once it starts.
 */
export function dragDecision(axis: 'x' | 'y' | undefined, threshold: number, dx: number, dy: number): 'wait' | 'accept' | 'reject' {
  if (Math.hypot(dx, dy) < threshold) return 'wait';
  if (axis === 'x' && Math.abs(dx) < Math.abs(dy)) return 'reject';
  if (axis === 'y' && Math.abs(dy) < Math.abs(dx)) return 'reject';
  return 'accept';
}

class DragRecognizer {
  private readonly owner = currentOwner();
  readonly flags: number;
  readonly params: number[];
  ox = 0;
  oy = 0;
  lock = 3;
  constructor(readonly options: DragOptions) {
    this.flags = dragFlags(options);
    this.params = dragParams(options);
  }
  thresholdFor(type: PointerType): number {
    if (this.options.threshold !== undefined) return this.options.threshold;
    if (this.options.x !== undefined || this.options.y !== undefined) return 8;
    return type === 'touch' ? 8 : 3;
  }
  accepts(type: PointerType): boolean {
    return this.options.listener !== false && acceptsDevice(this.options.pointerTypes, type);
  }
  stopMotion(): void {
    this.options.x?.stop();
    this.options.y?.stop();
  }
  begin(state: DragState): void {
    const axes = (this.flags & 3) === 0 ? 3 : (this.flags & 3);
    this.lock = axes === 3 && (this.flags & GestureFlag.DirectionLock) !== 0
      ? (Math.abs(state.dx) >= Math.abs(state.dy) ? 1 : 2)
      : axes;
    this.ox = this.options.x?.get() ?? 0;
    this.oy = this.options.y?.get() ?? 0;
    if (this.options.onStart !== undefined) guard(() => untracked(() => this.options.onStart!(state)), this.owner);
  }
  move(state: DragState): void {
    this.writeMotion(state.dx, state.dy);
    if (this.options.onMove !== undefined) guard(() => untracked(() => this.options.onMove!(state)), this.owner);
  }
  end(state: DragState, stale: boolean): void {
    const vxSec = stale || (this.lock & 1) === 0 ? 0 : state.vx * 1000;
    const vySec = stale || (this.lock & 2) === 0 ? 0 : state.vy * 1000;
    const p = this.params, f = p[8]! > 0 ? p[8]! : FRICTION;
    const spring: TransitionSpec = { type: 'spring', stiffness: p[9]!, damping: p[10]!, mass: p[11]! };
    const go = (value: MotionValue | undefined, on: boolean, origin: number, lo: number, hi: number, vel: number): void => {
      if (value === undefined || !on) return;
      if (state.canceled) { value.jump(origin); return; }
      const plan = releasePlan(this.flags, lo, hi, this.options.snapTo ?? [], f, value.get(), vel);
      if (plan.kind === 1) void value.animateTo(plan.target, { ...spring, velocity: plan.velocity });
      else if (plan.kind === 2) {
        const t: TransitionSpec = { type: 'decay', velocity: plan.velocity, timeConstant: -1000 / Math.log(f), restSpeed: REST_SPEED };
        if (lo === lo) t.min = lo;
        if (hi === hi) t.max = hi;
        void value.animateTo(undefined, t);
      }
    };
    go(this.options.x, (this.lock & 1) !== 0, this.ox, p[2]!, p[3]!, vxSec);
    go(this.options.y, (this.lock & 2) !== 0, this.oy, p[4]!, p[5]!, vySec);
    if (this.options.onEnd !== undefined) guard(() => untracked(() => this.options.onEnd!(state)), this.owner);
  }
  private writeMotion(dx: number, dy: number): void {
    const p = this.params;
    if ((this.lock & 1) !== 0 && this.options.x !== undefined) this.options.x.set(constrain(this.ox + dx, p[2]!, p[3]!, p[1]!));
    if ((this.lock & 2) !== 0 && this.options.y !== undefined) this.options.y.set(constrain(this.oy + dy, p[4]!, p[5]!, p[1]!));
  }
}

class PinchRecognizer {
  private readonly owner = currentOwner();
  s0 = 1;
  r0 = 0;
  constructor(readonly options: PinchOptions, readonly writesTouchMotion: boolean) {}
  begin(): void {
    this.s0 = this.options.scale?.get() ?? 1;
    this.r0 = this.options.rotate?.get() ?? 0;
    this.options.scale?.stop();
    this.options.rotate?.stop();
  }
  emit(state: PinchState): void {
    const writeMotion = state.source === 'trackpad' || this.writesTouchMotion;
    if (writeMotion && state.last && state.canceled) {
      // A cancelled pinch puts the values back where it started, as on the compositor.
      this.options.scale?.set(this.s0);
      this.options.rotate?.set(this.r0);
    } else if (writeMotion && !state.first) {
      if (this.options.scale !== undefined) {
        this.options.scale.set(clampScale(this.s0 * state.scale, this.options.min, this.options.max));
      }
      // Trackpad rotation (Safari GestureEvent, macOS rotate, Wayland pinch) drives `rotate` like two fingers do
      if (this.options.rotate !== undefined) {
        this.options.rotate.set(this.r0 + state.angle);
      }
    }
    if (state.first) {
      if (this.options.onStart !== undefined) guard(() => untracked(() => this.options.onStart!(state)), this.owner);
    } else if (state.last) {
      if (this.options.onEnd !== undefined) guard(() => untracked(() => this.options.onEnd!(state)), this.owner);
    } else {
      if (this.options.onMove !== undefined) guard(() => untracked(() => this.options.onMove!(state)), this.owner);
    }
  }
}

class Recognizer {
  constructor(
    readonly kind: string,
    readonly drag: DragRecognizer | undefined = undefined,
    readonly swipe: SwipeOptions | undefined = undefined,
    readonly pinch: PinchRecognizer | undefined = undefined,
    readonly long: LongPress | undefined = undefined,
  ) {}
}

class Point {
  constructor(readonly id: number, public x: number, public y: number, readonly type: PointerType) {}
}

export class GestureHub {
  readonly recognizers: Recognizer[] = [];
  private readonly points: Point[] = [];
  private started = false;
  private wheelStarted = false;
  private moved = false;
  private long = false;
  private multiple = false;
  /** After a multi-pointer pinch ends by lifting one finger, ignore remaining fingers until all lift. */
  private waitingAllUp = false;
  private x0 = 0;
  private y0 = 0;
  private startOffsetX = 0;
  private startOffsetY = 0;
  private px = 0;
  private py = 0;
  private time = 0;
  private vx = 0;
  private vy = 0;
  private distance = 1;
  private prevAngle = 0;
  private accAngle = 0;
  private lastScale = 1;
  private winner: Recognizer | undefined;
  private claiming = false;
  /** Drags that rejected this pointer sequence (dragDecision 'reject'). */
  private readonly rejected = new Set<Recognizer>();
  private readonly longTimers: number[] = [];
  /** Desktop trackpad wheel-pinch session state. */
  private wheelPinching = false;
  private wheelScale = 1;
  private wheelTimer: number | undefined;
  private wheelLastEvent: WheelEvent | undefined;
  /** A GestureEvent pinch is running (gesturestart .. gestureend). */
  private gesturePinching = false;
  /** The pointer whose long press fired (contextMenu() drops the contextmenu event a browser sends for the same press). */
  longPointer: number | undefined = undefined;

  constructor(readonly element: Element, readonly bridge: GestureBridge) {}

  start(): void {
    if (!this.started) {
      this.started = true;
      for (const kind of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave'] as const) {
        this.bridge.listen(kind, event => this.pointer(event as PointerEvent));
      }
    }
    if (!this.wheelStarted && this.recognizers.some(r => r.pinch !== undefined && r.pinch.options.trackpad !== false)) {
      this.wheelStarted = true;
      this.bridge.listen('wheel', event => this.wheel(event as WheelEvent));
      for (const kind of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
        this.bridge.listen(kind, event => this.gesture(event as GestureEvent));
      }
    }
  }

  add(recognizer: Recognizer): void {
    if (recognizer.long !== undefined) {
      for (const other of this.recognizers) {
        if (other.long !== undefined && other.long.menu !== recognizer.long.menu) {
          const overlapsTouch =
            acceptsDevice(recognizer.long.pointerTypes, 'touch') && acceptsDevice(other.long.pointerTypes, 'touch');
          if (overlapsTouch) {
            throw new Error('lapis: press({ onLongPress }) and contextMenu() on the same element: a long press can only mean one thing');
          }
        }
      }
    }
    this.recognizers.push(recognizer);
    this.start();
    defer(() => {
      const index = this.recognizers.indexOf(recognizer);
      if (index >= 0) this.recognizers.splice(index, 1);
      if (this.winner === recognizer) this.winner = undefined;
      if (this.recognizers.length === 0 || !this.points.length) this.reset();
    });
  }

  reset(): void {
    for (const id of this.longTimers) this.bridge.cancel(id);
    this.longTimers.length = 0;
    if (this.wheelTimer !== undefined) {
      this.bridge.cancel(this.wheelTimer);
      this.wheelTimer = undefined;
    }
    this.wheelPinching = false;
    this.wheelLastEvent = undefined;
    for (const p of this.points) {
      if (this.element.hasPointerCapture(p.id)) this.element.releasePointerCapture(p.id);
    }
    this.points.length = 0;
    this.winner = undefined;
    this.multiple = false;
    this.waitingAllUp = false;
  }

  private localOf(clientX: number, clientY: number): { readonly x: number; readonly y: number } {
    const box = this.element.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  }

  private cancelLongTimers(): void {
    for (const id of this.longTimers) this.bridge.cancel(id);
    this.longTimers.length = 0;
  }

  private dragState(event: PointerEvent, deltaX: number, deltaY: number, first: boolean, last: boolean, canceled: boolean,
                    at = new Point(event.pointerId, event.clientX, event.clientY, event.pointerType)): DragState {
    const loc = this.localOf(at.x, at.y);
    return {
      clientX: at.x,
      clientY: at.y,
      offsetX: loc.x,
      offsetY: loc.y,
      startX: this.startOffsetX,
      startY: this.startOffsetY,
      dx: at.x - this.x0,
      dy: at.y - this.y0,
      deltaX,
      deltaY,
      vx: this.vx,
      vy: this.vy,
      pointerId: at.id,
      pointerType: at.type,
      first,
      last,
      canceled,
      event,
    };
  }

  private pinchState(
    event: PointerEvent | WheelEvent | GestureEvent,
    scale: number,
    angle: number,
    clientX: number,
    clientY: number,
    first: boolean,
    last: boolean,
    canceled: boolean,
    source: 'touch' | 'trackpad',
  ): PinchState {
    const loc = this.localOf(clientX, clientY);
    return {
      scale,
      angle,
      originX: loc.x,
      originY: loc.y,
      clientX,
      clientY,
      first,
      last,
      canceled,
      source,
      event,
    };
  }

  private claim(event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    // A native host takes the capture from a descendant that holds it by sending it `pointercancel`, which bubbles here before
    // setPointerCapture returns: that is this gesture winning the pointer, not the end of it.
    this.claiming = true;
    for (const p of this.points) this.element.setPointerCapture(p.id);
    this.claiming = false;
  }

  /** A GestureEvent pinch (cumulative scale and rotation), the one trackpad path that carries rotation. */
  private gesture(event: GestureEvent): void {
    const pinches = this.recognizers.filter(r => r.pinch !== undefined && r.pinch.options.trackpad !== false);
    if (pinches.length === 0) return;
    event.preventDefault();
    if (event.type === 'gesturestart') {
      this.gesturePinching = true;
      const startState = this.pinchState(event, 1, 0, event.clientX, event.clientY, true, false, false, 'trackpad');
      for (const r of pinches) {
        r.pinch!.begin();
        r.pinch!.emit(startState);
      }
      return;
    }
    if (!this.gesturePinching) return;
    const last = event.type === 'gestureend';
    if (last) this.gesturePinching = false;
    const state = this.pinchState(event, event.scale, event.rotation, event.clientX, event.clientY, false, last,
      last && event.canceled === true, 'trackpad');
    for (const r of pinches) r.pinch!.emit(state);
  }

  private wheel(event: WheelEvent): void {
    if (!event.ctrlKey) return;
    const pinches = this.recognizers.filter(r => r.pinch !== undefined && r.pinch.options.trackpad !== false);
    if (pinches.length === 0) return;
    event.preventDefault();
    // A browser that sends GestureEvents (Safari) may also send the ctrl-wheel of the same pinch: one path only.
    if (this.gesturePinching) return;
    this.wheelLastEvent = event;
    if (!this.wheelPinching) {
      if (event.phase === 'end' || event.phase === 'cancel' || event.phase === 'momentum') return;
      this.wheelPinching = true;
      this.wheelScale = 1;
      const startState = this.pinchState(event, 1, 0, event.clientX, event.clientY, true, false, false, 'trackpad');
      for (const r of pinches) {
        r.pinch!.begin();
        r.pinch!.emit(startState);
      }
    }
    if (event.deltaY !== 0) {
      // Line-mode deltas in pixels; one notch of a mouse wheel is a step, not a jump.
      const delta = Math.max(-20, Math.min(20, event.deltaY * (event.deltaMode === 1 ? 16 : 1)));
      this.wheelScale *= Math.exp(-delta * 0.01);
    }
    const ended = event.phase === 'end' || event.phase === 'cancel';
    const canceled = event.phase === 'cancel';
    if (!ended) {
      const moveState = this.pinchState(event, this.wheelScale, 0, event.clientX, event.clientY, false, false, false, 'trackpad');
      for (const r of pinches) r.pinch!.emit(moveState);
      if (this.wheelTimer !== undefined) this.bridge.cancel(this.wheelTimer);
      this.wheelTimer = this.bridge.timer(() => {
        this.wheelTimer = undefined;
        if (!this.wheelPinching || this.wheelLastEvent === undefined) return;
        const lastEv = this.wheelLastEvent;
        this.wheelPinching = false;
        this.wheelLastEvent = undefined;
        const endState = this.pinchState(lastEv, this.wheelScale, 0, lastEv.clientX, lastEv.clientY, false, true, false, 'trackpad');
        for (const r of this.recognizers) {
          if (r.pinch !== undefined && r.pinch.options.trackpad !== false) r.pinch.emit(endState);
        }
      }, WHEEL_PINCH_END_MS);
    } else {
      if (this.wheelTimer !== undefined) {
        this.bridge.cancel(this.wheelTimer);
        this.wheelTimer = undefined;
      }
      this.wheelPinching = false;
      this.wheelLastEvent = undefined;
      const endState = this.pinchState(event, this.wheelScale, 0, event.clientX, event.clientY, false, true, canceled, 'trackpad');
      for (const r of pinches) r.pinch!.emit(endState);
    }
  }

  private pointer(event: PointerEvent): void {
    if (this.claiming && event.type === 'pointercancel') return;
    const held = this.points.some(p => p.id === event.pointerId);
    if (event.type === 'pointerleave') {
      if (held && this.winner === undefined) this.cancelLongTimers();
      return;
    }
    // Before anything is won nothing is captured: a release outside is never heard, and the point is found stale by a second
    // press of it or by a mouse moving with no button down.
    if (held && this.winner === undefined && !this.multiple
      && (event.type === 'pointerdown' || (event.type === 'pointermove' && event.pointerType === 'mouse' && event.buttons === 0))) this.reset();
    if (event.type === 'pointerdown') {
      if (event.button > 0) return;
      if (this.points.some(p => p.id === event.pointerId)) return;
      this.points.push(new Point(event.pointerId, event.clientX, event.clientY, event.pointerType));
      if (this.points.length === 1) {
        this.rejected.clear();
        const loc = this.localOf(event.clientX, event.clientY);
        this.x0 = this.px = event.clientX;
        this.y0 = this.py = event.clientY;
        this.startOffsetX = loc.x;
        this.startOffsetY = loc.y;
        this.time = this.bridge.now();
        this.vx = 0;
        this.vy = 0;
        this.moved = false;
        this.multiple = false;
        this.waitingAllUp = false;
        this.long = false;
        this.longPointer = undefined;
        for (const r of this.recognizers) {
          if (r.drag !== undefined && r.drag.accepts(event.pointerType)) r.drag.stopMotion();
          const long = r.long;
          if (long === undefined || (long.menu && event.pointerType === 'mouse') || !acceptsDevice(long.pointerTypes, event.pointerType)) continue;
          if (event.pointerType !== 'mouse') this.bridge.claimLongPress();
          const timer = this.bridge.timer(() => this.bridge.afterInput(() => {
            if (!this.longTimers.includes(timer) || this.moved || this.multiple || this.long || !this.recognizers.includes(r)) return;
            this.long = true;
            if (long.menu) this.longPointer = event.pointerId;
            this.bridge.consume(event.pointerId);
            guard(() => untracked(() => long.fire(event)), long.owner);
          }), long.ms);
          this.longTimers.push(timer);
        }
      } else if (this.points.length === 2) {
        this.cancelLongTimers();
        if (this.winner?.drag !== undefined) {
          // The drag is the first finger's: its end says where that one is.
          const first = this.points[0]!;
          const cancelState = this.dragState(event, 0, 0, false, true, true, first);
          this.winner.drag.end(cancelState, true);
        }
        this.multiple = true;
        this.waitingAllUp = false;
        this.winner = undefined;
        const a = this.points[0]!, b = this.points[1]!;
        this.distance = Math.max(0.001, Math.hypot(b.x - a.x, b.y - a.y));
        this.prevAngle = Math.atan2(b.y - a.y, b.x - a.x);
        this.accAngle = 0;
        this.lastScale = 1;
        const pinches = this.recognizers.filter(r => r.pinch !== undefined);
        if (pinches.length > 0) {
          this.claim(event);
          const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
          const startState = this.pinchState(event, 1, 0, cx, cy, true, false, false, 'touch');
          for (const r of pinches) {
            r.pinch!.begin();
            r.pinch!.emit(startState);
          }
        }
      }
      return;
    }

    const p = this.points.find(pt => pt.id === event.pointerId);
    if (!p) return;
    const prevX = this.px, prevY = this.py;
    p.x = event.clientX;
    p.y = event.clientY;
    const end = event.type === 'pointerup' || event.type === 'pointercancel';
    const cancel = event.type === 'pointercancel';

    if (this.multiple) {
      if (!this.waitingAllUp && this.points.length >= 2) {
        const pinches = this.recognizers.filter(r => r.pinch !== undefined);
        if (pinches.length > 0) {
          this.claim(event);
          const a = this.points[0]!, b = this.points[1]!;
          const dx = b.x - a.x, dy = b.y - a.y;
          const scale = Math.hypot(dx, dy) / this.distance;
          const ang = Math.atan2(dy, dx);
          let da = ang - this.prevAngle;
          if (da > Math.PI) da -= 2 * Math.PI;
          else if (da < -Math.PI) da += 2 * Math.PI;
          this.accAngle += da;
          this.prevAngle = ang;
          this.lastScale = scale;
          const angleDeg = this.accAngle * 180 / Math.PI;
          const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
          if (end) {
            this.waitingAllUp = true;
            const endState = this.pinchState(event, this.lastScale, angleDeg, cx, cy, false, true, cancel, 'touch');
            for (const r of pinches) r.pinch!.emit(endState);
          } else {
            const moveState = this.pinchState(event, scale, angleDeg, cx, cy, false, false, false, 'touch');
            for (const r of pinches) r.pinch!.emit(moveState);
          }
        }
      }
    } else if (!this.waitingAllUp) {
      const now = this.bridge.now();
      const dt = now - this.time;
      const stepX = event.clientX - prevX;
      const stepY = event.clientY - prevY;
      if (!end && (stepX !== 0 || stepY !== 0)) {
        const effDt = Math.max(1, dt);
        const ix = stepX / effDt, iy = stepY / effDt;
        const fresh = dt === 0 || dt > STALE_MS || this.winner === undefined;
        this.vx = fresh ? ix : 0.8 * ix + 0.2 * this.vx;
        this.vy = fresh ? iy : 0.8 * iy + 0.2 * this.vy;
        this.time = now;
      }
      this.px = event.clientX;
      this.py = event.clientY;

      const totalDx = event.clientX - this.x0;
      const totalDy = event.clientY - this.y0;
      if (Math.hypot(totalDx, totalDy) > 8) {
        this.moved = true;
        this.cancelLongTimers();
      }
      const state = this.dragState(event, stepX, stepY, false, end, cancel);
      if (!this.winner && !end && !this.long) {
        this.winner = this.recognizers.find(r => {
          if (r.drag !== undefined) {
            if (!r.drag.accepts(p.type) || this.rejected.has(r)) return false;
            const decision = dragDecision(r.drag.options.axis, r.drag.thresholdFor(p.type), totalDx, totalDy);
            if (decision === 'reject') this.rejected.add(r);
            return decision === 'accept';
          }
          if (r.swipe !== undefined) {
            if (!acceptsDevice(r.swipe.pointerTypes, p.type)) return false;
            return Math.hypot(totalDx, totalDy) >= (r.swipe.minDistance ?? 30);
          }
          return false;
        });
        if (this.winner) {
          this.moved = true;
          this.cancelLongTimers();
          this.winner.drag?.begin({ ...state, first: true, last: false });
        }
      }
      if (this.winner) {
        this.claim(event);
        if (end) {
          const stale = this.bridge.now() - this.time > STALE_MS;
          if (this.winner.drag !== undefined) {
            this.winner.drag.end(state, stale);
          }
          const swipe = this.winner.swipe;
          if (!cancel && swipe !== undefined) {
            const speed = stale ? 0 : Math.hypot(this.vx, this.vy);
            const minVel = swipe.minVelocity ?? 0.15;
            const direction = Math.abs(totalDx) >= Math.abs(totalDy)
              ? (totalDx < 0 ? 'left' : 'right')
              : (totalDy < 0 ? 'up' : 'down');
            if (speed >= minVel && (!swipe.direction || swipe.direction === direction)) {
              untracked(() => swipe.onSwipe(state));
            }
          }
        } else {
          this.winner.drag?.move(state);
        }
      }
    }

    if (end) {
      if (this.multiple && event.type === 'pointerup') this.bridge.consume(p.id);
      if (cancel) this.longPointer = undefined;
      if (this.element.hasPointerCapture(p.id)) this.element.releasePointerCapture(p.id);
      this.points.splice(this.points.indexOf(p), 1);
      if (!this.points.length) this.reset();
    }
  }
}

/** One hub per element, made by the first gesture attachment; it lives as long as the element. */
const gestureHubs = new WeakMap<Element, GestureHub>();

/** The host side of a compositor gesture on a mounted element (drag.ts GestureOps). */
function compositorOps(element: Element): GestureOps {
  const b = hubOf(element).bridge;
  return {
    bind: (kind: number, flags: number, vx: number, vy: number, params: number[], snaps: number[]): boolean =>
      b.bindGesture(kind, flags, vx, vy, params, snaps),
    node: b.node,
    local: (clientX: number, clientY: number): { readonly x: number; readonly y: number } => {
      const box = element.getBoundingClientRect();
      return { x: clientX - box.left, y: clientY - box.top };
    },
  };
}

function attachment(recognizer: Recognizer): Attachment<Element> {
  return element => { hubOf(element).add(recognizer); };
}

/** The gesture hub of a mounted element (press(), contextMenu(), drag(), pinch(), swipe() share it), made on first use. */
export function hubOf(element: Element): GestureHub {
  let hub = gestureHubs.get(element);
  if (hub !== undefined) return hub;
  if (!isElementMounted(element)) throw new Error('Gesture attachment requires a mounted UI element');
  const { host, node } = getElementBinding(element);
  hub = new GestureHub(element, {
    listen: (kind, fn) => host.listen(node, kind, fn),
    now: () => host.now(),
    timer: (fn, ms) => host.timer(fn, ms),
    cancel: id => host.cancelTimer(id),
    bindGesture: (kind, flags, vx, vy, params, snaps) => host.bindGesture(node, kind, flags, vx, vy, params, snaps),
    gestureCtl: action => host.gestureCtl(node, action),
    consume: id => host.consumePointer(id),
    claimLongPress: () => host.claimLongPress(),
    afterInput: fn => host.afterInput(fn),
    node,
  });
  gestureHubs.set(element, hub);
  return hub;
}

/** `press({ onDoublePress, onLongPress })`. A long press swallows the pointer's pointerup and click. */
export function press(options: PressOptions): Attachment<Element> {
  return element => {
    const onLong = options.onLongPress, onDouble = options.onDoublePress;
    if (onLong !== undefined) {
      hubOf(element).add(new Recognizer('press', undefined, undefined, undefined, new LongPress(onLong, options.longPressMs ?? 500, false, options.pointerTypes)));
    }
    if (onDouble !== undefined) {
      // A browser's dblclick is a MouseEvent without a pointerType: the press before it says which device it was.
      let pressed: string | undefined;
      const down = (event: Event): void => { pressed = (event as PointerEvent).pointerType; };
      element.addEventListener('pointerdown', down);
      const listener = (event: Event): void => {
        const ptr = event as PointerEvent;
        const type = (ptr.pointerType as string | undefined) ?? pressed;
        if (options.pointerTypes !== undefined && type !== undefined && !(options.pointerTypes as readonly string[]).includes(type)) return;
        onDouble(event as MouseEvent);
      };
      element.addEventListener('dblclick', listener);
      const own = Scope.current();
      defer(() => { if (!leaving(own)) { element.removeEventListener('pointerdown', down); element.removeEventListener('dblclick', listener); } });
    }
  };
}

/** contextMenu()'s long press (context-menu.ts): touch and pen only; mouse users press the secondary button. */
export function menuPress(element: Element, fire: (event: PointerEvent) => void, ms: number): GestureHub {
  const hub = hubOf(element);
  hub.add(new Recognizer('menu', undefined, undefined, undefined, new LongPress(fire, ms, true)));
  return hub;
}

/**
 * Unified single-pointer drag / pan recognizer:
 * - Pass `x` / `y` MotionValues (without `onMove` / `pointerTypes`) to run on the 0-frame native compositor with release springs / momentum / snapping.
 * - Pass `onStart` / `onMove` / `onEnd` (with or without `x` / `y` MotionValues) or `pointerTypes` for reactive callbacks and device filtering.
 */
export function drag(options: DragOptions): Attachment<Element> {
  const hasMotion = options.x !== undefined || options.y !== undefined;
  const hasCallbacks = options.onStart !== undefined || options.onMove !== undefined || options.onEnd !== undefined;
  if (!hasMotion && !hasCallbacks) {
    throw new TypeError('drag requires an x/y MotionValue or an onStart/onMove/onEnd callback');
  }
  if ((options.x !== undefined && options.x.readonly) || (options.y !== undefined && options.y.readonly)) {
    throw new Error('lapis: drag writes its values; a derived (read-only) MotionValue cannot be dragged');
  }
  const compositorEligible = hasMotion && options.onMove === undefined && options.pointerTypes === undefined;
  return element => {
    if (compositorEligible) {
      const ops = compositorOps(element);
      let bound = false;
      // Bound again when `listener`, which may be a getter, turns the drag off or on.
      effect(() => {
        void options.listener;
        const unbind = untracked(() => bindDrag(options, ops));
        if (unbind !== null) { bound = true; defer(unbind); }
      });
      if (bound) return;
    }
    hubOf(element).add(new Recognizer('drag', new DragRecognizer(options)));
  };
}

export function swipe(options: SwipeOptions): Attachment<Element> {
  return attachment(new Recognizer('swipe', undefined, options));
}

/**
 * Unified two-finger touch + desktop trackpad (`wheel` with `ctrlKey`) pinch & rotate recognizer:
 * drives `scale` / `rotate` MotionValues and/or `onStart` / `onMove` / `onEnd` callbacks with focal point `(originX, originY)`.
 */
export function pinch(options: PinchOptions): Attachment<Element> {
  const hasMotion = options.scale !== undefined || options.rotate !== undefined;
  const hasCallbacks = options.onStart !== undefined || options.onMove !== undefined || options.onEnd !== undefined;
  if (!hasMotion && !hasCallbacks) {
    throw new TypeError('pinch requires a scale/rotate MotionValue or an onStart/onMove/onEnd callback');
  }
  return element => {
    let compositorBound = false;
    if (hasMotion && !hasCallbacks) {
      const unbind = bindPinch(options, compositorOps(element));
      if (unbind !== null) {
        defer(unbind);
        compositorBound = true;
      }
    }
    // GestureHub always handles desktop trackpad wheel-pinch, and handles two-finger touch whenever not offloaded to the compositor.
    if (!compositorBound || options.trackpad !== false) {
      hubOf(element).add(new Recognizer('pinch', undefined, undefined, new PinchRecognizer(options, !compositorBound)));
    }
  };
}
