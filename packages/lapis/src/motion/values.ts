/**
 * Values of @lapisui/core/motion: two MotionValue backends.
 *
 * - Native (CompositorCore): values live in the compositor's value table. TS writes (set / jump / animateTo / stop); the compositor advances animations, evaluates derived values and writes them into bound
 *   element channels; `subscribe` is delivered coalesced once per frame (nothing sent without subscribers); `.value` reads the value presented in the last frame and does not track. The host (host/native/values-native.ts)
 *   passes ValueChange / ValueEnd / ValueFault events to dispatchValueEvent.
 * - Script (ScriptCore): Web (rAF), @lapisui/core/testing (virtual clock) and values given an explicit MotionClock. Animation uses Track (same formulas as anim.rs of the compositor);
 *   derived values call `fn` in TS.
 *
 * Binding (style={{ x: v }}) is bindStyle; only compositor properties can be bound (translate, scale, rotate, opacity, background color, border color); layout properties have no MotionValue in the types.
 */
import { atCaller, compositorFn as compositorFnMacro, derive as deriveMacro } from '#macros';
import { own, tracking, untracked } from '../signals/core.js';
import type { Subscription } from '../signals/core.js';
import { parseColor } from '../styling/color.js';
import { backend, motionState } from '#values-backend';

export type Easing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'circIn' | 'circOut' | 'circInOut' | 'backIn' | 'backOut' | 'backInOut' | 'anticipate' | readonly [number, number, number, number];
/** Durations and delays are in seconds; velocity is units per second. */
export interface TransitionSpec {
  type?: 'spring' | 'tween' | 'keyframes' | 'decay' | 'inertia' | false;
  duration?: number; ease?: Easing | readonly Easing[]; delay?: number;
  /** Springs use duration (default .25 s) and bounce (-1 overdamped, 0 critical, 1 undamped). */
  visualDuration?: number; bounce?: number; stiffness?: number; damping?: number; mass?: number; velocity?: number;
  repeat?: number; repeatType?: 'loop' | 'reverse' | 'mirror'; times?: readonly number[];
  min?: number; max?: number; timeConstant?: number; restSpeed?: number;
}
type NumericTarget = number | readonly number[];
/** An injectable frame clock also makes standalone motion values deterministic in tests. */
export interface MotionClock { now(): number; requestFrame(callback: (time: number) => void): void }
/** Installed only by lapis/testing. A real window in the same isolate keeps its compositor. */
export interface TestMotion extends MotionClock {
  readonly current: TestMotion | undefined;
  resolve(value: CompositorCore): ScriptCore;
  /** null jumps to the goal without queuing a frame. */
  begin(track: Track): MotionClock | null;
}
let testMotion: TestMotion | undefined;
export function setTestMotion(clock: TestMotion | undefined): void { testMotion = clock; }
function usesCompositor(): boolean { return backend !== null && !testMotion?.current; }
let frameRequester: (callback: (time: number) => void) => void = callback => { setTimeout(() => callback(performance.now()), 16); };
export function registerFrameRequester(fn: (callback: (time: number) => void) => void): void { frameRequester = fn; }
const defaultClock: MotionClock = {
  now: () => performance.now(),
  requestFrame: callback => frameRequester(callback),
};
let scriptClock: MotionClock = defaultClock;
/** Default for script values without an explicit clock. */
export function setScriptClock(clock: MotionClock | null): void { scriptClock = clock ?? defaultClock; }

export function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError('Motion '+name+' must be finite');
  return value;
}
function clampTo(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
export function bezier(ease: Easing): readonly [number, number, number, number] {
  if (typeof ease !== 'string') return ease;
  switch (ease) {
    case 'linear': return [0,0,1,1];
    case 'easeIn': return [.42,0,1,1];
    case 'easeOut': return [0,0,.58,1];
    case 'easeInOut': return [.42,0,.58,1];
    case 'circIn': return [.55,0,1,.45];
    case 'circOut': return [0,.55,.45,1];
    case 'circInOut': return [.85,0,.15,1];
    case 'backIn': return [.31,.01,.66,-.59];
    case 'backOut': return [.33,1.53,.69,.99];
    case 'backInOut': return [.68,-.6,.32,1.6];
    case 'anticipate': return [.36,0,.66,-.56];
  }
}
function curve(x: number, ease: Easing): number {
  if (x <= 0 || x >= 1) return clampTo(x,0,1);
  const b = bezier(ease);
  if(b[0]===b[1]&&b[2]===b[3])return x;
  const at = (t: number, p: number, q: number): number => 3*(1-t)*(1-t)*t*p+3*(1-t)*t*t*q+t*t*t;
  let lo=0, hi=1;
  for(let i=0;i<24;i++){const mid=(lo+hi)/2;if(at(mid,b[0],b[2])<x)lo=mid;else hi=mid;}
  return at((lo+hi)/2,b[1],b[3]);
}
export function segmentEase(ease: TransitionSpec['ease'], index: number): Easing {
  if (ease === undefined) return [.25,.1,.35,1];
  if (typeof ease === 'string') return ease;
  const list = ease as readonly (number | Easing)[];
  if (typeof list[0] === 'number') return ease as Easing;
  const items = ease as readonly Easing[];
  return items[index] ?? items[items.length-1] ?? 'linear';
}
/** Exact damped-oscillator solution, so refresh rate does not change its path. */
function springAt(time: number, from: number, to: number, velocity: number, stiffness: number, damping: number, mass: number): number {
  const omega=Math.sqrt(stiffness/mass), alpha=damping/(2*mass), offset=from-to;
  if(Math.abs(alpha-omega)<1e-6)return to+Math.exp(-alpha*time)*(offset+(velocity+alpha*offset)*time);
  if(alpha<omega){const frequency=Math.sqrt(omega*omega-alpha*alpha);return to+Math.exp(-alpha*time)*(offset*Math.cos(frequency*time)+(velocity+alpha*offset)/frequency*Math.sin(frequency*time));}
  const root=Math.sqrt(alpha*alpha-omega*omega), a=-alpha+root, b=-alpha-root, c=(velocity-b*offset)/(a-b);
  return to+c*Math.exp(a*time)+(offset-c)*Math.exp(b*time);
}
/** Spring parameters of a spec (Motion's visualDuration / bounce, or stiffness / damping / mass). */
export function springOf(spec: TransitionSpec): { stiffness: number; damping: number; mass: number } {
  const mass=spec.mass??1;
  // Preserve Motion's visualDuration and partial physical parameter defaults.
  const visual=spec.visualDuration;
  const physical=visual===undefined&&(spec.stiffness!==undefined||spec.damping!==undefined);
  const omega=visual===undefined?2*Math.PI/Math.max(.001,spec.duration??.25):6/Math.max(.001,visual);
  const ratio=1-clampTo(spec.bounce??0,-1,visual===undefined?1:.95);
  const stiffness=spec.stiffness??(physical?100:omega*omega*mass);
  const damping=spec.damping??(physical?10:2*omega*mass*ratio);
  if(!(Number.isFinite(mass)&&Number.isFinite(stiffness)&&Number.isFinite(damping)&&mass>0&&stiffness>0&&damping>=0))throw new RangeError('Motion spring requires positive mass/stiffness and non-negative damping');
  return {stiffness,damping,mass};
}
function isSpring(target: NumericTarget | undefined, spec: TransitionSpec): boolean {
  return !Array.isArray(target)&&(spec.type==='spring'||(spec.type===undefined&&(spec.stiffness!==undefined||spec.damping!==undefined||spec.mass!==undefined||spec.visualDuration!==undefined||spec.bounce!==undefined)));
}
interface TransitionPlan {
  decay: boolean;
  spring: boolean;
  points: number[];
  delay: number;
  duration: number;
  repeats: number;
  times: readonly number[] | undefined;
  last: number;
}

function transitionPlan(from: number, target: NumericTarget | undefined, spec: TransitionSpec, color = false): TransitionPlan {
  const decay = spec.type === 'decay' || spec.type === 'inertia';
  if (target === undefined && !decay) throw new TypeError('Motion animateTo needs a target except for decay');
  if (color && typeof target !== 'number') throw new TypeError('Motion color values animate to a single color');
  const points = typeof target === 'number' ? [from, finite(target, 'target')] : target === undefined ? [from, from] : Array.from(target);
  if (points.length === 0) throw new RangeError('Motion keyframes cannot be empty');
  for (const point of points) finite(point, 'keyframe');
  const delay = finite(Math.max(0, spec.delay ?? 0), 'delay') * 1000;
  const duration = finite(Math.max(0, spec.duration ?? (points.length > 2 ? .8 : .3)), 'duration') * 1000;
  const repeats = spec.repeat ?? 0;
  if (!(repeats >= 0) || (!Number.isInteger(repeats) && repeats !== Infinity)) throw new RangeError('Motion repeat must be a non-negative integer or Infinity');
  const times = spec.times;
  if (times && (times.length !== points.length || times[0] !== 0 || times[times.length - 1] !== 1 || times.some((v, i) => !Number.isFinite(v) || v < 0 || v > 1 || (i > 0 && v < times[i - 1]!)))) throw new RangeError('Motion times must match keyframes and increase from 0 to 1');
  const last = points[points.length - 1]!;
  return { decay, spring: isSpring(target, spec), points, delay, duration, repeats, times, last };
}

/** A frame-driven animation track (the Web, tests and explicit clocks; the `animate` attachment). `finish(done)` settles animateTo. */
export class Track {
  value: number; target: number; velocity=0;
  private generation=0;
  private finish: ((done: boolean) => void) | undefined;
  /** `rested`: the velocity went to zero, which may not change the value. */
  constructor(value: number, readonly clock: MotionClock, readonly publish: (value: number) => void, private readonly rested: () => void = () => {}) { this.value=finite(value,'value');this.target=value; }
  write(value: number, speed = this.velocity): void {
    const stopped = this.velocity !== 0 && speed === 0;
    this.velocity = speed;
    this.value = value;
    this.publish(value);
    if (stopped) this.rested();
  }
  private rest(): void {if(this.velocity!==0){this.velocity=0;this.rested();}}
  private interrupt(): void {this.generation++;const finish=this.finish;this.finish=undefined;finish?.(false);}
  stop(): void {this.interrupt();this.rest();}
  set(value: number): void {finite(value,'value');this.interrupt();this.target=value;this.write(value,0);}
  animate(target: NumericTarget | undefined, spec: TransitionSpec = {}): Promise<boolean> {
    const from = this.value, inheritedVelocity = this.velocity;
    const { decay, spring, points, delay, duration, repeats, times, last } = transitionPlan(from, target, spec);
    const velocity=finite(spec.velocity??inheritedVelocity,'velocity');
    const {stiffness,damping,mass}=springOf(spring?spec:{});
    const tau=finite(Math.max(.001,(spec.timeConstant??325)/1000),'timeConstant'), rest=finite(Math.max(.001,spec.restSpeed??.01),'restSpeed');
    let goal=last;
    if(decay)goal=clampTo(from+velocity*tau,spec.min??-Infinity,spec.max??Infinity);
    this.interrupt();
    // A module-level script value takes the clock when the animation starts, for the whole track.
    const test = testMotion?.current;
    const clock = test && (this.clock === defaultClock || this.clock === test) ? test.begin(this) : this.clock;
    this.target=goal;
    if(clock===null||spec.type===false||(!spring&&!decay&&duration===0)||points.length===1){this.write(goal,0);return Promise.resolve(true);}
    const version = this.generation, start = clock.now();
    const promise=new Promise<boolean>(resolve=>{this.finish=resolve;});
    if(delay>0)this.rest();
    if(version!==this.generation)return promise;
    let previousTime=start, previousValue=from;
    const frame=(time:number):void=>{
      if(version!==this.generation)return;
      const elapsed=Math.max(0,time-start-delay), seconds=elapsed/1000;
      if(time<start+delay){clock.requestFrame(frame);return;}
      let value=from, done=false;
      if(spring){
        value=springAt(seconds,from,goal,velocity,stiffness,damping,mass);
        const speed=(springAt(seconds+.001,from,goal,velocity,stiffness,damping,mass)-value)*1000;
        done=Math.abs(value-goal)<.001&&Math.abs(speed)<rest;
      } else if(decay){
        value=clampTo(from+velocity*tau*(1-Math.exp(-seconds/tau)),spec.min??-Infinity,spec.max??Infinity);
        done=Math.abs(velocity*Math.exp(-seconds/tau))<rest||value===goal;
      } else {
        const total=duration*(repeats+1);done=elapsed>=total;
        const iteration=done?repeats:Math.floor(elapsed/duration);
        let progress=done?1:(elapsed%duration)/duration;
        if(spec.repeatType!=='loop'&&spec.repeatType!==undefined&&iteration%2===1)progress=1-progress;
        let index=0;
        while(index<points.length-2&&progress>=(times?.[index+1]??(index+1)/(points.length-1)))index++;
        const lo=times?.[index]??index/(points.length-1), hi=times?.[index+1]??(index+1)/(points.length-1);
        const mix=curve(hi===lo?1:(progress-lo)/(hi-lo),segmentEase(spec.ease,index));
        value=points[index]!+(points[index+1]!-points[index]!)*mix;
        if(done)goal=value;
      }
      const speed=time===previousTime?0:(value-previousValue)*1000/(time-previousTime);
      previousTime=time;previousValue=value;
      if(done){const finish=this.finish;this.finish=undefined;finish?.(true);}
      this.write(done?goal:value,speed);
      if(version!==this.generation)return;
      if(done)this.rest();else clock.requestFrame(frame);
    };
    clock.requestFrame(frame);
    return promise;
  }
}

// ───────── Color: line-by-line port of color.rs (add, subtract, multiply, divide only; bit-identical to the compositor) ─────────

let srgbTable: number[] | null = null;
function root5(a: number): number {
  if (a <= 0) return 0;
  let y = 1;
  for (let i = 0; i < 100; i++) { const y2 = y * y, n = (4 * y + a / (y2 * y2)) / 5; if (!(n < y)) break; y = n; }
  return y;
}
function decodeByte(c: number): number {
  if (c <= 0.04045) return c / 12.92;
  const x = (c + 0.055) / 1.055, x2 = x * x;
  return x2 * root5(x2);
}
function lut(): number[] {
  if (srgbTable === null) { const t: number[] = []; for (let i = 0; i < 256; i++) t.push(decodeByte(i / 255)); srgbTable = t; }
  return srgbTable!;
}
function cbrtNewton(x: number): number {
  if (x === 0) return 0;
  if (x < 0) return -cbrtNewton(-x);
  let y = x > 1 ? x : 1;
  for (let i = 0; i < 200; i++) { const n = (2 * y + x / (y * y)) / 3; if (!(n < y)) break; y = n; }
  return y;
}
function encode(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  const t = lut();
  let lo = 0, hi = 255;
  while (lo < hi) { const m = (lo + hi + 1) >> 1, mid = (t[m - 1]! + t[m]!) / 2; if (v >= mid) lo = m; else hi = m - 1; }
  return lo;
}
function toLab(c: number): number[] {
  const alpha = (c % 256) / 255;
  if (alpha === 0) return [0, 0, 0, 0];
  const t = lut();
  const r = t[Math.floor(c / 16777216) % 256]!, g = t[Math.floor(c / 65536) % 256]!, b = t[Math.floor(c / 256) % 256]!;
  const l = cbrtNewton(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = cbrtNewton(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = cbrtNewton(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [(0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s) * alpha, (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * alpha,
    (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * alpha, alpha];
}
function fromLab(pl: number, pa: number, pb: number, alpha0: number): number {
  const alpha = alpha0 < 0 ? 0 : alpha0 > 1 ? 1 : alpha0;
  const a8 = Math.trunc(Math.floor(alpha * 255 + 0.5));
  if (a8 === 0) return 0;
  const ll = pl / alpha, aa = pa / alpha, bb = pb / alpha;
  const l1 = ll + 0.3963377774 * aa + 0.2158037573 * bb, m1 = ll - 0.1055613458 * aa - 0.0638541728 * bb, s1 = ll - 0.0894841775 * aa - 1.291485548 * bb;
  const l = l1 * l1 * l1, m = m1 * m1 * m1, s = s1 * s1 * s1;
  const r = encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const b = encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return r * 16777216 + g * 65536 + b * 256 + a8;
}
function colorWord(x: number): number { return x >= 4294967295 ? 4294967295 : x > 0 ? Math.trunc(x) : 0; }
/** Color at t (0..1) between 0xRRGGBBAA colors: premultiplied-alpha OKLab interpolation, bit-identical to the compositor (color.rs, MixColor of the expression engine). */
export function mixColor(a: number, b: number, t: number): number {
  if (t !== t) return NaN;
  const pa = toLab(colorWord(a)), pb = toLab(colorWord(b));
  return fromLab(pa[0]! + (pb[0]! - pa[0]!) * t, pa[1]! + (pb[1]! - pa[1]!) * t, pa[2]! + (pb[2]! - pa[2]!) * t, pa[3]! + (pb[3]! - pa[3]!) * t);
}
/** Color string or 0xRRGGBBAA to 0xRRGGBBAA. */
export function colorValue(value: string | number): number {
  const result = typeof value === 'number' ? colorWord(value) : parseColor(value);
  if (result < 0) throw new TypeError('Unsupported motion color ' + value);
  return result;
}
export function clamp(x: number, lo: number, hi: number): number { return Math.min(Math.max(x, lo), hi); }
export function mix(a: number, b: number, t: number): number { return a + (b - a) * t; }
/** Piecewise linear (as Interp of the expression engine): clamped at the ends with clamp (default true), else extrapolated from the end segments. */
export function interpolate(x: number, input: readonly number[], output: readonly number[], opts?: { clamp?: boolean }): number {
  if (x !== x) return NaN;
  const n = input.length;
  const clamped = opts?.clamp !== false;
  if (clamped && x <= input[0]!) return output[0]!;
  if (clamped && x >= input[n - 1]!) return output[n - 1]!;
  let i = 0;
  while (i + 2 < n && x >= input[i + 1]!) i++;
  const u = (x - input[i]!) / (input[i + 1]! - input[i]!);
  return output[i]! + (output[i + 1]! - output[i]!) * u;
}

// ───────── Expression engine programs (ir arrays; transform builds them at run time, the macro emits the same format) ─────────

import { ProgramBuilder, VM } from './program.js';
export { VM };
/** Expanded compositor function data `{ ir, fn, src }`. `ir` runs on the compositor's expression engine, `fn` on the Web. */
export interface CompositorFnData<R = number> { readonly ir: readonly number[]; readonly fn: (...args: number[]) => R; readonly src?: string | undefined }
/** A compositor function: callable inside `derive` / `compositorFn` before macro expansion, and carries `{ ir, fn, src }` after expansion. */
export interface CompositorFn<R = number> extends CompositorFnData<R> { (...args: number[]): R }
function notExpanded(name: string): Error { return new Error(name + '() was not expanded by the Lapis macro (configure lith.macros / the Vite plugin)'); }

// ───────── Backends ─────────

/** Native value table (implemented by host/native/values-native.ts over lith:native:lapis). read returns NaN if unreadable. */
export interface ValueBackend {
  create(value: number, flags: number): number;
  set(vid: number, value: number, keep: boolean): void;
  /** kind as MotionKind; flags as AnimFlag */
  animate(vid: number, kind: number, duration: number, p0: number, p1: number, p2: number, p3: number, flags: number, from: number, target: number, velocity: number, delayMs: number): void;
  /** keys: groups of 6 (offset, value, x1, y1, x2, y2) */
  keyframes(vid: number, periodMs: number, iterations: number, direction: number, delayMs: number, keys: number[]): void;
  stop(vid: number): void;
  release(vid: number): void;
  subscribe(vid: number, on: boolean): void;
  derive(ir: readonly number[], inputs: number[]): number[];
  builtin(op: number, source: number, p0: number, p1: number, p2: number): number;
  read(vid: number, field: number): number;
  /** Upper bound of the scrollable range of the containers bound to vid (mode 0: intersection; 1: union); +∞ / 0 with no bound container */
  scrollRange(vid: number, mode: number): number;
}
class Listeners {
  private fns: { fn: (value: number) => void }[] = [];
  private last = NaN;
  get size(): number { return this.fns.length; }
  add(fn: (value: number) => void, value: number): () => void {
    const entry = { fn };
    const off = (): void => { const i = this.fns.indexOf(entry); if (i >= 0) this.fns.splice(i, 1); };
    if (!this.size) this.last = value;
    this.fns.push(entry);
    try { untracked(() => fn(value)); }
    catch (error) { off(); throw error; }
    return off;
  }
  notify(value: number): void {
    if (value === this.last && (value !== 0 || 1 / value === 1 / this.last)) return;
    if (value !== value && this.last !== this.last) return;
    this.last = value;
    if (this.fns.length === 0) return;
    const fns = this.fns.slice();
    untracked(() => { for (const { fn } of fns) fn(value); });
  }
}

interface Core {
  scrolls?: ScrollOwner[];
  mapping?: Mapping;
  readonly vid: number;
  readonly readonly: boolean;
  readonly listeners: Listeners;
  target: number;
  get(): number;
  velocity(): number;
  set(value: number, keep: boolean): void;
  animate(target: NumericTarget | undefined, spec: TransitionSpec): Promise<boolean>;
  stop(): void;
  listen(fn: (value: number) => void): () => void;
  dispose(): void;
}

export class ScriptCore implements Core {
  mapping?: Mapping;
  readonly vid = 0;
  readonly track: Track;
  /** Called when the velocity went to zero: velocity(this). */
  readonly rested = new Set<() => void>();
  /** Of a derived value: ends what it is computed from. */
  release: (() => void) | undefined;
  private progress: Track | null = null;
  constructor(value: number, clock: MotionClock, readonly readonly: boolean, readonly color: boolean, readonly listeners = new Listeners()) {
    this.track = new Track(value, clock, next => this.listeners.notify(next), () => { for (const fn of [...this.rested]) untracked(fn); });
  }
  get target(): number { return this.track.target; }
  set target(_value: number) {}
  get(): number { return this.track.value; }
  velocity(): number { return this.track.velocity; }
  private writable(): void { if (this.readonly) throw new Error('MotionValue: a derived value is read-only'); }
  set(value: number, _keep: boolean): void { this.writable(); this.progress?.stop(); this.track.set(this.color ? colorWord(value) : value); }
  write(value: number): void { this.track.write(value); }
  animate(target: NumericTarget | undefined, spec: TransitionSpec): Promise<boolean> {
    this.writable();
    if (!this.color) return this.track.animate(target, spec);
    if (typeof target !== 'number') throw new TypeError('Motion color values animate to a single color');
    this.stop();
    const from = this.track.value, to = colorWord(target), clock = this.track.clock;
    this.track.target = to;
    const progress = new Track(0, clock, p => this.track.write(p >= 1 ? to : mixColor(from, to, p)));
    this.progress = progress;
    return progress.animate(1, spec.type === 'decay' || spec.type === 'inertia' ? { type: false } : spec);
  }
  stop(): void { this.progress?.stop(); this.progress = null; if (!this.readonly) this.track.stop(); }
  listen(fn: (value: number) => void): () => void { return this.listeners.add(fn, this.track.value); }
  dispose(): void {
    this.stop();
    this.track.stop();
    const release = this.release; this.release = undefined;
    release?.();
  }
}

/** TransitionSpec to a compositor animation command (interpreted as Track does: spring, tween, decay, keyframes) */
function animateNative(core: CompositorCore, b: ValueBackend, target: NumericTarget | undefined, spec: TransitionSpec): void {
  const from = core.get();
  const { decay, spring, points, delay, duration, repeats, times, last } = transitionPlan(from, target, spec, core.color);
  const explicitFrom = Array.isArray(target);
  if (decay) {
    const velocity = spec.velocity ?? core.velocity();
    finite(velocity, 'velocity');
    const tau = finite(Math.max(.001, (spec.timeConstant ?? 325) / 1000), 'timeConstant'), rest = finite(Math.max(.001, spec.restSpeed ?? .01), 'restSpeed');
    const lo = spec.min ?? -1e30, hi = spec.max ?? 1e30, bounded = spec.min !== undefined || spec.max !== undefined;
    core.target = clampTo(from + velocity * tau, spec.min ?? -Infinity, spec.max ?? Infinity);
    b.animate(core.vid, 3, 0, Math.exp(-1 / tau), bounded ? lo : 0, bounded ? hi : 0, rest, spec.velocity === undefined ? 0 : 2, 0, from, velocity, delay);
    return;
  }
  core.target = last;
  if (spec.type === false || (!spring && duration === 0) || points.length === 1) {
    b.animate(core.vid, 0, 0, 0, 0, 0, 0, 0, 0, last, 0, delay);
    return;
  }
  const velocityFlag = spec.velocity === undefined ? 0 : 2, velocity = spec.velocity ?? 0;
  if (spring && repeats === 0) {
    const s = springOf(spec);
    b.animate(core.vid, 2, 0, s.stiffness, s.damping, s.mass, 0, velocityFlag | (explicitFrom ? 1 : 0), points[0]!, last, velocity, delay);
    return;
  }
  if (points.length === 2 && repeats === 0 && times === undefined) {
    const e = bezier(segmentEase(spec.ease, 0));
    b.animate(core.vid, 1, duration, e[0], e[1], e[2], e[3], velocityFlag | (explicitFrom ? 1 : 0), points[0]!, last, velocity, delay);
    return;
  }
  // keyframes (replacing): offset, value, curve to the next frame; repeat gives the count, reverse / mirror alternate
  const keys: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const e = bezier(segmentEase(spec.ease, i));
    keys.push(times?.[i] ?? i / (points.length - 1), points[i]!, e[0], e[1], e[2], e[3]);
  }
  const direction = spec.repeatType === 'reverse' || spec.repeatType === 'mirror' ? 2 : 0;
  b.keyframes(core.vid, Math.max(duration, 0.001), repeats === Infinity ? 0 : repeats + 1, direction, delay, keys);
}

export class CompositorCore implements Core {
  scrolls?: ScrollOwner[];
  readonly listeners = new Listeners();
  private pending: ((done: boolean) => void)[] = [];
  private local: number;
  private localVelocity = 0;
  private faulted = false;
  disposed = false;
  target: number;
  /** The window the value was made in. Another one has its own values under the same numbers. */
  private readonly home = motionState();
  constructor(private readonly id: number, value: number, readonly readonly: boolean, readonly color: boolean, readonly src: string) {
    this.local = value;
    this.target = value;
    this.home.values.set(id, this);
  }
  get vid(): number {
    if (motionState() !== this.home) throw new Error('lapis: a MotionValue works only in the window it was made in; make one per window, and keep what they share in a signal');
    return this.id;
  }
  get(): number {
    if (!this.disposed && backend !== null) { const v = backend.read(this.vid, 0); if (v === v) this.local = v; }
    return this.local;
  }
  velocity(): number {
    if (!this.disposed && backend !== null) { const v = backend.read(this.vid, 1); if (v === v) this.localVelocity = v; }
    return this.localVelocity;
  }
  private writable(): ValueBackend | null {
    if (this.readonly) throw new Error('MotionValue: a derived value is read-only' + (this.src ? ' (' + this.src + ')' : ''));
    return this.disposed ? null : backend;
  }
  /** number of bound scroll containers (a TS write outside the range of all of them warns once in dev) */
  scrollBound = 0;
  private warnedRange = false;
  set(value: number, keep: boolean): void {
    finite(value, 'value');
    const b = this.writable(); if (b === null) return;
    const v = this.color ? colorWord(value) : value;
    if (this.scrollBound > 0 && !this.warnedRange) {
      // TS writes are not clamped (content may grow afterwards); warn when out of range of all bound containers (as of the last layout)
      const max = b.scrollRange(this.vid, 1);
      if (max > 0 && (v < 0 || v > max + 0.5)) {
        this.warnedRange = true;
        console.error('lapis: MotionValue written outside every bound scroll container (0..' + max + '): ' + v + '; readers clamp it, scrollRange(v) gives the common range');
      }
    }
    b.set(this.vid, v, keep);
    this.local = v; this.target = v; this.localVelocity = 0;
    this.listeners.notify(v);
  }
  animate(target: NumericTarget | undefined, spec: TransitionSpec): Promise<boolean> {
    const b = this.writable();
    if (b === null) return Promise.resolve(false);
    animateNative(this, b, target, spec);
    return new Promise<boolean>(resolve => { this.pending.push(resolve); });
  }
  stop(): void { const b = this.writable(); if (b !== null) b.stop(this.vid); }
  listen(fn: (value: number) => void): () => void {
    const id = this.vid;
    const toggle = (on: boolean): void => {
      if (!this.listeners.size && !this.disposed && backend !== null) backend.subscribe(id, on);
    };
    toggle(true);
    let off: (() => void) | undefined;
    try { off = this.listeners.add(fn, this.get()); }
    catch (error) { toggle(false); throw error; }
    return () => {
      if (!off) return;
      if (!this.disposed) void this.vid;
      off(); off = undefined;
      toggle(false);
    };
  }
  /** compositor events (6 ValueChange, 7 ValueEnd, 10 ValueFault) */
  event(kind: number, a: number, b: number): void {
    if (kind === 6) { this.local = a; this.localVelocity = b; this.listeners.notify(a); }
    else if (kind === 7) { const resolve = this.pending.shift(); if (resolve !== undefined) resolve(b === 0); }
    else if (kind === 10 && !this.faulted) {
      this.faulted = true;
      // b: 0 a NaN output, otherwise the compositor has no such value (1 its program, 2 its inputs)
      console.error((b === 0 ? 'lapis: a compositor function produced NaN; the value keeps its previous frame' : 'lapis: the compositor refused a derived value; it keeps its first value') + (this.src ? ' (' + this.src + ')' : '') + (a >= 0 ? ' at instruction ' + a : ''));
    }
  }
  dispose(): void {
    if (this.disposed) return;
    if (backend !== null) backend.release(this.vid);
    this.home.values.delete(this.id);
    this.end();
  }
  /** What a test left. A value whose window has closed has nobody to write to: it only keeps it. */
  restore(value: number): void {
    if (this.disposed) { this.local = value; this.target = value; this.localVelocity = 0; }
    else if (this.get() !== value) this.set(value, false);
  }
  /** Released, or its window closed: it keeps its last value. */
  end(): void {
    this.disposed = true;
    const pending = this.pending; this.pending = [];
    for (const resolve of pending) resolve(false);
  }
}

/** Value events received by the host (CompositorEventKind 6 / 7 / 10). */
export function dispatchValueEvent(kind: number, id: number, a: number, b: number): void {
  const core = motionState().values.get(id);
  if (core !== undefined) core.event(kind, a, b);
}

// ───────── MotionValue ─────────

class ValueSubscription implements Subscription {
  constructor(readonly off: () => void) {}
  unsubscribe(): void { this.off(); }
  [Symbol.dispose](): void { this.off(); }
}
let warnedTracked = false;
abstract class ValueHandle {
  /** @internal */
  get core(): Core {
    if (testMotion && this.original instanceof CompositorCore) return testMotion.current?.resolve(this.original) ?? this.original;
    return this.original;
  }
  private readonly disown: () => void;
  constructor(private readonly original: Core) { this.disown = own(() => this.dispose()); }
  /** The latest presented value. Not tracked: use `subscribe`, a binding (`style={{ x: v }}`) or a derived value to follow it. */
  get value(): number {
    if (tracking() && !warnedTracked) {
      warnedTracked = true;
      console.error('lapis: MotionValue.value read inside a reactive scope is not tracked; use subscribe(), bind the value (style={{ x: v }}) or derive a value');
    }
    return this.core.get();
  }
  set value(value: number) { this.core.set(value, true); }
  /** Same as `value`, without the tracking warning (Motion's `get()`). */
  get(): number { return this.core.get(); }
  peek(): number { return this.core.get(); }
  get velocity(): number { return this.core.velocity(); }
  /** Whether the value is derived (read-only): writes throw. */
  get readonly(): boolean { return this.core.readonly; }
  /** The compositor value id (0 for script values). @internal */
  get vid(): number { return this.core.vid; }
  set(value: number): void { this.core.set(value, true); }
  /** Write the value and reset its velocity. */
  jump(value: number): void { this.core.set(value, false); }
  target(): number { return this.core.target; }
  /** Resolves true when the animation reaches its target, false when it is interrupted (set, stop, another animateTo) or rejected. */
  animateTo(value: NumericTarget | undefined, transition?: TransitionSpec): Promise<boolean> { return this.core.animate(value, transition ?? {}); }
  stop(): void { this.core.stop(); }
  /** Called with the current value now and with every change after it, at most once per frame for compositor values. */
  subscribe(fn: (value: number) => void): Subscription { return new ValueSubscription(this.core.listen(fn)); }
  dispose(): void {
    const core = this.core;
    if (core !== this.original) core.dispose();
    this.original.dispose();
    this.disown();
  }
  [Symbol.dispose](): void { this.dispose(); }
}
/** A number animated and derived on the compositor thread (native) or the main thread (Web, tests). */
export class MotionValue extends ValueHandle {
  readonly kind = 'number' as const;
  constructor(value: number, clock?: MotionClock, core?: Core) {
    super(core ?? makeCore(finite(value, 'value'), clock, false));
  }
}
/** A color (0xRRGGBBAA) value: animates in premultiplied OKLab; binds to backgroundColor / borderColor. */
export class MotionColor extends ValueHandle {
  readonly kind = 'color' as const;
  constructor(value: string | number, clock?: MotionClock, core?: Core) {
    super(core ?? makeCore(colorValue(value), clock, true));
  }
  override animateTo(value: NumericTarget | string | undefined, transition?: TransitionSpec): Promise<boolean> {
    return this.core.animate(typeof value === 'string' ? colorValue(value) : value, transition ?? {});
  }
}
export type AnyMotionValue = MotionValue | MotionColor;

let warnedClock = false;
function makeCore(value: number, clock: MotionClock | undefined, color: boolean): Core {
  if (clock !== undefined && !warnedClock) {
    warnedClock = true;
    console.error('lapis: motionValue(v, clock) is deprecated: the value runs on the script clock, not the compositor; use renderTest({ motion: "clock" }) in tests');
  }
  clock ??= testMotion?.current;
  if (clock === undefined && backend !== null) return new CompositorCore(backend.create(value, color ? 1 : 0), value, false, color, '');
  return new ScriptCore(value, clock ?? scriptClock, false, color);
}

/** Attachment-owned channels use the host clock on script hosts only. */
export function attachmentValue(seed: number, paint: boolean, clock: MotionClock): AnyMotionValue {
  const core = usesCompositor() ? undefined : new ScriptCore(seed, clock, false, paint);
  return paint ? new MotionColor(seed, undefined, core) : new MotionValue(seed, undefined, core);
}
export function motionValue(value: number, clock?: MotionClock): MotionValue { return new MotionValue(value, clock); }
export function motionColor(value: string | number, clock?: MotionClock): MotionColor { return new MotionColor(value, clock); }

/** Clock of a derived script value: the clock of the first script input (values derived from an explicit clock follow it), else the current script clock */
function clockOf(inputs: readonly AnyMotionValue[]): MotionClock {
  for (const v of inputs) if (v.core instanceof ScriptCore) return v.core.track.clock;
  return testMotion?.current ?? scriptClock;
}
function onCompositor(inputs: readonly AnyMotionValue[]): boolean {
  return usesCompositor() && inputs.every(v => v.core instanceof CompositorCore && !(v.core as CompositorCore).disposed);
}

/** Common path of derived values: native uploads the ir, script calls fn when inputs change. Returns nOut read-only values. */
function derived(inputs: readonly AnyMotionValue[], ir: readonly number[], fn: (args: number[]) => number[], color: boolean, src: string): AnyMotionValue[] {
  const nOut = ir[2] ?? 0;
  const wrap = (core: Core): AnyMotionValue => color ? new MotionColor(0, undefined, core) : new MotionValue(0, undefined, core);
  if (onCompositor(inputs)) {
    const vids = backend!.derive(ir, inputs.map(v => v.core.vid));
    const first = fn(inputs.map(v => v.core.get()));
    return vids.map((vid, k) => wrap(new CompositorCore(vid, first[k] ?? 0, true, color, src)));
  }
  const args = (): number[] => inputs.map(v => v.core.get());
  const start = fn(args());
  const cores: ScriptCore[] = [];
  for (let k = 0; k < nOut; k++) cores.push(new ScriptCore(start[k] ?? 0, clockOf(inputs), true, color));
  const recompute = (): void => { const out = fn(args()); for (let k = 0; k < cores.length; k++) { const v = out[k]!, core = cores[k]!; if (v === v && core.release !== undefined) core.write(v); } };
  const subs: (() => void)[] = [];
  let ready = false;
  for (const input of inputs) subs.push(input.core.listen(() => { if (ready) recompute(); }));
  ready = true;
  let used = cores.length;
  for (const core of cores) core.release = () => { if (--used === 0) for (const off of subs) off(); };
  return cores.map(core => wrap(core));
}

/**
 * A value derived from others by a compositor function: `derive([scrollY], (y) => Math.max(0.5, 1 - y / 400))`.
 * Native expands arrows into `{ ir, fn }`; script hosts execute the original function. Tuple results give several values.
 */
export function derive(inputs: readonly AnyMotionValue[], f: CompositorFnData<readonly number[]> | ((...args: number[]) => readonly number[])): MotionValue[];
export function derive(inputs: readonly AnyMotionValue[], f: CompositorFnData<number | boolean> | ((...args: number[]) => number | boolean)): MotionValue;
export function derive(inputs: readonly AnyMotionValue[], f: CompositorFnData<unknown> | ((...args: number[]) => unknown)): MotionValue | MotionValue[] {
  if (atCaller) return deriveMacro(inputs, f) as MotionValue;
  // compositorFn returns a callable carrying the same program as an inline expansion.
  const cfn = f as CompositorFnData<unknown>;
  if (typeof f === 'function' && (!Array.isArray(cfn.ir) || typeof cfn.fn !== 'function')) {
    if (onCompositor(inputs)) throw notExpanded('derive');
    const script = { fn: f };
    const initial = script.fn(...inputs.map(v => v.core.get()));
    const values = derived(inputs, [0, inputs.length, numbers(initial).length], args => numbers(script.fn(...args)), false, '') as MotionValue[];
    return Array.isArray(initial) ? values : values[0]!;
  }
  const nIn = cfn.ir[1] ?? 0, nOut = cfn.ir[2] ?? 0;
  if (nIn !== inputs.length) throw new Error('derive: ' + inputs.length + ' inputs but the function takes ' + nIn + ' parameter' + (nIn === 1 ? '' : 's'));
  const first = cfn.fn(...inputs.map(v => v.core.get()));
  const tuple = Array.isArray(first);
  if (numbers(first).length !== nOut) throw new Error('derive: the program has ' + nOut + ' outputs but the function returns ' + numbers(first).length);
  const values = derived(inputs, cfn.ir, args => checked(cfn, args, numbers(cfn.fn(...args))), false, cfn.src ?? '') as MotionValue[];
  return tuple ? values : values[0]!;
}
/** Result of fn to outputs (booleans are 0 / 1, also inside tuples) */
function numbers(r: unknown): number[] {
  if (typeof r === 'boolean') return [r ? 1 : 0];
  if (typeof r === 'number') return [r];
  const out: number[] = [];
  for (const x of r as readonly unknown[]) out.push(typeof x === 'boolean' ? (x ? 1 : 0) : x as number);
  return out;
}
// In dev mode, script values (Web, @lapisui/core/testing) also run the ir with the TS reference interpreter (vm.ts) and warn once when it differs from fn.
// Both sides use the same engine's Math, so compare bit by bit (NaN equals NaN, −0 differs from 0). Production registers nothing and only calls fn.
let irCheck: ((ir: readonly number[], args: readonly number[]) => number[]) | null = null;
/** Registers (null turns off) the dev-mode ir / fn comparison: turned on by Web dev builds (registerWebClasses) and lapis/testing. */
export function checkCompositorFns(run: ((ir: readonly number[], args: readonly number[]) => number[]) | null): void { irCheck = run; }
function checked(cfn: CompositorFnData<unknown>, args: readonly number[], out: number[]): number[] {
  if (irCheck === null) return out;
  const mismatched = motionState().mismatched;
  if (mismatched.has(cfn.ir)) return out;
  let want: number[];
  try { want = irCheck(cfn.ir, args); } catch (error) {
    mismatched.add(cfn.ir);
    console.error('lapis: ' + (cfn.src ? cfn.src + ': ' : '') + (error instanceof Error ? error.message : String(error)).replace(/^lapis: /, '') + ' (the compositor would reject it)');
    return out;
  }
  let same = want.length === out.length;
  for (let i = 0; same && i < out.length; i++) { const a = out[i]!, b = want[i]!; same = a === b ? (a !== 0 || 1 / a === 1 / b) : (a !== a && b !== b); }
  if (!same) {
    mismatched.add(cfn.ir);
    console.error('lapis: a compositor function and its expression-engine program disagree' + (cfn.src ? ' (' + cfn.src + ')' : '') + ': fn(' + args.join(', ') + ') = [' + out.join(', ') + '], ir = [' + want.join(', ') + ']; this is a Lapis macro bug, please report it');
  }
  return out;
}
/** A top-level compositor function (the macro expands it; inlined into derive calls). */
export function compositorFn<R>(f: CompositorFnData<R> | ((...args: number[]) => R)): CompositorFn<R> {
  if (atCaller) return compositorFnMacro(f) as CompositorFn<R>;
  if (typeof f === 'function') { if (usesCompositor()) throw notExpanded('compositorFn'); return f as CompositorFn<R>; }
  const data: CompositorFnData<R> = f;
  function wrapped(...args: number[]): R {
    return data.fn(...args);
  }
  wrapped.ir = data.ir;
  wrapped.fn = data.fn;
  wrapped.src = data.src;
  return wrapped;
}

/**
 * Range mapping without the macro: input stops → numbers, or colors (strings / 0xRRGGBBAA) mixed in premultiplied OKLab.
 * `clamp` (default true) holds the end values outside the input range. Runs on the compositor's expression engine.
 */
export function transform(value: AnyMotionValue, input: readonly number[], output: readonly number[], opts?: { clamp?: boolean }): MotionValue;
export function transform(value: AnyMotionValue, input: readonly number[], output: readonly (string | number)[], opts?: { clamp?: boolean; color: true }): MotionColor;
export function transform(value: AnyMotionValue, input: readonly number[], output: readonly string[], opts?: { clamp?: boolean }): MotionColor;
export function transform(value: AnyMotionValue, input: readonly number[], output: readonly (string | number)[], opts?: { clamp?: boolean; color?: boolean }): AnyMotionValue {
  const n = input.length;
  const color = opts?.color === true || output.some(o => typeof o === 'string');
  if (n < 2 || n !== output.length) throw new RangeError('transform: input and output need the same length (at least 2)');
  if (n > (color ? 24 : 32)) throw new RangeError('transform: at most ' + (color ? 24 : 32) + ' stops');
  for (let i = 0; i < n; i++) { finite(input[i]!, 'input'); if (i > 0 && !(input[i]! > input[i - 1]!)) throw new RangeError('transform: input must increase'); }
  const b = new ProgramBuilder(1);
  if (!color) {
    const ys = output.map(o => finite(o as number, 'output'));
    const clamped = opts?.clamp !== false;
    const t = b.table(input, ys, clamped ? 3 : 0);
    b.out(0, b.op(VM.interp, 0, t));
    const fn = (args: number[]): number[] => [interpolate(args[0]!, input, ys, { clamp: clamped })];
    const out = derived([value], b.ir(), fn, false, 'transform')[0]!;
    // script value: record the piecewise linear mapping, so the Web host can compile "scroll container, transform, element opacity / transform" into a CSS scroll-driven animation
    if (clamped && out.core instanceof ScriptCore) out.core.mapping = { source: value.core, input: Array.from(input), output: ys };
    return out;
  }
  // color: x becomes a fractional segment number (0..n−1), segment i = MixColor(cᵢ, cᵢ₊₁, clamp(idx − i, 0, 1)), chosen by idx ≥ i (ends always clamped)
  const cs = output.map(o => colorValue(o));
  const index: number[] = [];
  for (let i = 0; i < n; i++) index.push(i);
  const idx = b.op(VM.interp, 0, b.table(input, index, 3));
  const zero = b.k(0), one = b.k(1);
  let result = 0;
  for (let i = 0; i < n - 1; i++) {
    const t = b.op(VM.clamp, i === 0 ? idx : b.op(VM.sub, idx, b.k(i)), zero, one);
    const c = b.op(VM.mixColor, b.k(cs[i]!), b.k(cs[i + 1]!), t);
    result = i === 0 ? c : b.op(VM.select, b.op(VM.ge, idx, b.k(i)), c, result);
  }
  b.out(0, result);
  const fn = (args: number[]): number[] => {
    const at = interpolate(args[0]!, input, index);
    let r = 0;
    for (let i = 0; i < n - 1; i++) { const c = mixColor(cs[i]!, cs[i + 1]!, clamp(at - i, 0, 1)); if (i === 0 || at >= i) r = c; }
    return [r];
  };
  return derived([value], b.ir(), fn, true, 'transform')[0]!;
}

/** Follow `source` with a spring (Motion's useSpring): runs on the compositor; frame-rate independent. */
export function springFollow(source: MotionValue, spec?: TransitionSpec): MotionValue {
  const s = springOf(spec ?? {});
  if (onCompositor([source])) {
    const vid = backend!.builtin(1, source.core.vid, s.stiffness, s.damping, s.mass);
    return new MotionValue(0, undefined, new CompositorCore(vid, source.core.get(), true, false, 'springFollow'));
  }
  const core = new ScriptCore(source.core.get(), clockOf([source]), true, false);
  core.release = source.core.listen(v => { void core.track.animate(v, { type: 'spring', stiffness: s.stiffness, damping: s.damping, mass: s.mass }); });
  return new MotionValue(0, undefined, core);
}

/** The velocity of `source` (units per second). */
export function velocity(source: AnyMotionValue): MotionValue {
  if (onCompositor([source])) {
    const vid = backend!.builtin(2, source.core.vid, 0, 0, 0);
    return new MotionValue(0, undefined, new CompositorCore(vid, 0, true, false, 'velocity'));
  }
  const core = new ScriptCore(0, clockOf([source]), true, false), from = source.core;
  const update = (): void => { core.write(from.velocity()); };
  const off = from.listen(update);
  if (from instanceof ScriptCore) from.rested.add(update);
  core.release = () => { off(); if (from instanceof ScriptCore) from.rested.delete(update); };
  return new MotionValue(0, undefined, core);
}

// ───────── Scroll binding ─────────

/** Operations a host gives for one scroll container (`<Scroll scrollX={v}>`). bind: native compositor binding (false without a compositor); the other three are the two-way sync of script values. */
export interface ScrollBindingOps {
  bind(prop: number, vid: number, quiet: boolean): boolean;
  /** current scroll position (this axis) */
  read(): number;
  /** scrolls to v at once (this axis; instant) */
  write(value: number): void;
  /** scroll event */
  listen(fn: () => void): () => void;
  /** maximum scroll of this axis (+∞ if unknown) */
  max(): number;
  /** host node (for the Web CSS scroll timeline) */
  readonly node: unknown;
}
/** A scroll container bound to a script value (scrollRange intersects them; a CSS scroll timeline needs exactly one) */
interface ScrollOwner { readonly axis: number; readonly node: unknown; readonly max: () => number }
/** Script output of transform() to its piecewise linear mapping (clamped at the ends) */
interface Mapping { readonly source: Core; readonly input: number[]; readonly output: number[] }
/**
 * Binds one axis of a scroll container (0 = scrollX, 1 = scrollY) to value both ways: while the user scrolls a container it is the writer and the other bound containers follow the value, each clamped to
 * its own range. Native does it on the compositor (same frame); script values (Web, tests) sync through scroll events, readers lag the writer by one frame (a limit of the Web platform).
 * quiet: TS does not watch this container's scroll events (native sets ScrollFlag.Quiet). Returns the unbind function.
 */
export function bindScroll(axis: number, value: AnyMotionValue, ops: ScrollBindingOps, quiet: boolean): () => void {
  if (value instanceof MotionColor) throw new Error('lapis: scroll' + (axis === 0 ? 'X' : 'Y') + ' needs a number value, not a color');
  const core = value.core;
  const prop = axis === 0 ? 7 : 8;
  if (core instanceof CompositorCore && !core.readonly && ops.bind(prop, core.vid, quiet)) {
    core.scrollBound++;
    return () => { core.scrollBound--; ops.bind(prop, 0, quiet); };
  }
  if (core instanceof CompositorCore && core.readonly && ops.bind(prop, core.vid, quiet)) return () => { ops.bind(prop, 0, quiet); };
  if (usesCompositor()) throw new Error('Native scrolling requires a compositor binding');
  // script value to container (instant scroll; readers clamp to their own range). Scroll events caused by this (dispatched synchronously, or later with the position
  // we scrolled to) are not user input; other scroll events write the value (this container is the writer)
  let echo = NaN, writing = false;
  const follow = (v: number): void => {
    const at = ops.read();
    if (Math.abs(at - Math.max(0, Math.min(ops.max(), v))) < 0.5) return;
    writing = true;
    try { ops.write(v); } finally { writing = false; }
    echo = ops.read();
  };
  const sub = value.subscribe(follow);
  const off = ops.listen(() => {
    if (writing) return;
    const at = ops.read();
    if (Math.abs(at - echo) < 0.5) return;
    echo = NaN;
    if (!value.readonly && Math.abs(at - value.get()) >= 0.5) value.set(at);
  });
  const owner: ScrollOwner = { axis, node: ops.node, max: () => ops.max() };
  const list = core.scrolls ?? [];
  list.push(owner);
  core.scrolls = list;
  return () => {
    sub.unsubscribe(); off();
    const i = list.indexOf(owner);
    if (i >= 0) list.splice(i, 1);
  };
}
/**
 * The range every scroll container bound to `value` can show: readers clamp to their own `[0, max]`, so TS clamps to this
 * intersection when it wants all of them to line up. `max` is Infinity when no container is bound (or none is laid out yet natively).
 */
export function scrollRange(value: AnyMotionValue): { min: number; max: number } {
  const core = value.core;
  if (core instanceof CompositorCore && backend !== null && !core.disposed) return { min: 0, max: backend.scrollRange(core.vid, 0) };
  let max = Infinity;
  for (const o of core.scrolls ?? []) max = Math.min(max, o.max());
  return { min: 0, max };
}

// ───────── Binding ─────────

export function isMotionValue(value: unknown): value is AnyMotionValue {
  return value instanceof MotionValue || value instanceof MotionColor;
}
/** Style property to compositor channel (Prop number; colors are BindProp.ColorBase + ColorSlot). Returns an empty array for properties that cannot be bound. */
export function bindCodes(property: string): number[] {
  switch (property) {
    case 'translateX': return [0];
    case 'translateY': return [1];
    case 'scaleX': return [2];
    case 'scaleY': return [3];
    case 'scale': return [2, 3];
    case 'opacity': return [4];
    case 'rotate': return [9];
    case 'backgroundColor': return [64];
    case 'borderColor': return [65];
    // <Path> trim and dash offset (Prop StrokeStart / StrokeEnd / DashOffset)
    case 'strokeStart': return [10];
    case 'strokeEnd': return [11];
    case 'strokeDashoffset': return [12];
  }
  return [];
}
/**
 * Bind a style property to `value`. `bind(prop, vid)` is the host's compositor binding (it returns false when the host has no
 * compositor); otherwise, and for script values, the binding follows the value with `set` (a direct style write, no component update).
 * Only compositor properties can be bound; a layout property throws (the JSX types already reject it). Returns the function that unbinds.
 */
/**
 * Web: when the scrolling of one container maps through transform (piecewise linear, clamped) to element opacity / translate / scale / rotate, the host can compile it into a CSS scroll-driven
 * animation (animation-timeline) without any JS. timeline(container, axis, input, output) returns a disposer; null if the host does not support it (then subscribe as usual).
 */
export type ScrollTimelineHook = (container: unknown, axis: number, input: readonly number[], output: readonly number[]) => (() => void) | null;
const timelineProperties = ['opacity', 'translateX', 'translateY', 'scale', 'rotate'];
function scrollTimeline(property: string, value: AnyMotionValue, timeline: ScrollTimelineHook | undefined): (() => void) | null {
  if (timeline === undefined || timelineProperties.indexOf(property) < 0) return null;
  const m = value.core.mapping;
  if (m === undefined) return null;
  const owners = m.source.scrolls;
  if (owners === undefined || owners.length !== 1) return null;
  return timeline(owners[0]!.node, owners[0]!.axis, m.input, m.output);
}
export function bindStyle(property: string, value: AnyMotionValue, set: (value: number | undefined) => void, bind: (prop: number, vid: number) => boolean, timeline?: ScrollTimelineHook): () => void {
  const codes = bindCodes(property);
  if (codes.length === 0) throw new Error('lapis: style.' + property + ' cannot be bound to a MotionValue (only translateX / translateY / scale / scaleX / scaleY / rotate / opacity / backgroundColor / borderColor, and <Path> strokeStart / strokeEnd / strokeDashoffset; layout stays on the UI thread)');
  const colorProperty = codes[0]! >= 64;
  if (colorProperty !== (value instanceof MotionColor)) throw new Error('lapis: style.' + property + (colorProperty ? ' needs a color value (motionColor / a color transform)' : ' needs a number value, not a color'));
  const core = value.core;
  if (core instanceof CompositorCore) {
    let bound = true;
    for (const code of codes) if (!bind(code, core.vid)) bound = false;
    if (bound) {
      set(undefined);
      return () => { for (const code of codes) bind(code, 0); };
    }
  }
  if (usesCompositor()) throw new Error('Native MotionValue requires a compositor binding for ' + property);
  const css = scrollTimeline(property, value, timeline);
  if (css !== null) { set(undefined); return css; }
  const sub = value.subscribe(v => set(v));
  return () => sub.unsubscribe();
}
