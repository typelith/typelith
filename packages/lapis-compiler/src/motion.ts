// Animation value parsing shared by the class and style layers: easing, time, transitionProperty, keyframes objects, the theme's animation shorthand.
// Pure functions; errors throw MotionError (messages without the property name; callers add it). The encoding (values in records) matches crates/lapis/src/ui/style.rs and ui/producer.rs:
//
// - Easing numbers (ease / aEase of a record): 0 linear, 1 in, 2 out, 3 in-out (Tailwind's cubic-bezier), 4 CSS ease
//   (0.25, 0.1, 0.25, 1), 5 custom cubic-bezier (parameters in ex1 … ey2 / ax1 … ay2), 6 spring (ex1 = bounce; the duration is the Motion library's
//   visualDuration, converted to stiffness / damping by Motions.springVisual on the UI thread).
// - transition bit set (as TRANSITION in style.ts): 1 colors, 2 opacity, 4 shadow, 8 position and transform, 16 size.
// - Keyframes (tracks of the Keyframes command): property numbers as Prop in wire.json (X 0, Y 1, ScaleX 2, ScaleY 3, Opacity 4, Rotate 9); values are offsets added / multiplied
//   onto the channel (translate px and rotate degrees add, scale and opacity multiply); percentage translation: Y uses LoopFlag.RelHeight (1, the compositor multiplies by height), X uses REL_WIDTH (2,
//   the UI thread converts by the box width when sending). Properties missing 0% / 100% get identity values (as in CSS, a missing end takes the element's own value). Color keyframes are not implemented
//   (keyframes are additive / multiplicative offsets, colors need replace semantics) and are an error.

import { parseEasing as easingOf, parseIterations, parseTime as timeOf } from "@lapisui/core/compiler-contracts";

export class MotionError extends Error {}
function bad(msg: string): never {
  throw new MotionError(msg);
}

/**
 * A value folded from source at compile time (a literal of a style object, a theme entry): JSON-like; an object literal is a
 * dictionary. The keyframes object of `animationName` and the theme's keyframes are this.
 */
export type Literal = string | number | boolean | null | undefined | readonly Literal[] | LiteralObject;
/** An object literal (a dictionary keyed by the property names). */
export interface LiteralObject {
  readonly [key: string]: Literal;
}

/** A timing function: its code and four parameters (parseEasing). */
export interface Easing {
  code: number;
  p: number[];
}
/** One key of a keyframes track. */
export interface KeyframeKey {
  offset: number;
  value: number;
  curve: readonly number[] | null;
}
/** One property's track (prop: wire.json's Prop). */
export interface KeyframeTrack {
  prop: number;
  flags: number;
  keys: KeyframeKey[];
}
/** normalizeKeyframes's result. */
export interface Keyframes {
  tracks: KeyframeTrack[];
}
/** parseAnimationShorthand's result. */
export interface Animation {
  name: string;
  duration: number;
  delay: number;
  ease: number;
  p: number[];
  iterations: number;
  direction: number;
  fill: number;
}

export const EASE_CSS = 4;
export const EASE_BEZIER = 5;
export const EASE_SPRING = 6;
// cubic bezier of easing numbers 0-4
export const EASE_CURVES: readonly (readonly number[])[] = [[0, 0, 1, 1], [0.4, 0, 1, 1], [0, 0, 0.2, 1], [0.4, 0, 0.2, 1], [0.25, 0.1, 0.25, 1]];

export const DIRECTION: Record<string, number> = { normal: 0, reverse: 1, alternate: 2, "alternate-reverse": 3 };
export const FILL: Record<string, number> = { none: 0, forwards: 1, backwards: 2, both: 3 };

// keyframe property numbers (Prop in wire.json) and identity values
export const P_X = 0, P_Y = 1, P_SX = 2, P_SY = 3, P_OPACITY = 4, P_ROTATE = 9;
export const REL_HEIGHT = 1;
export const REL_WIDTH = 2;
// identity: translate and rotate 0, scale and opacity 1
const identityOf = (prop: number): number => (prop === P_SX || prop === P_SY || prop === P_OPACITY ? 1 : 0);
const COLOR_PROPS = new Set([
  "color", "backgroundColor", "background-color", "borderColor", "border-color", "outlineColor", "ringColor", "shadowColor", "fill", "stroke",
  "background",
]);

const NUM = /^(-?(?:\d+(?:\.\d*)?|\.\d+))$/;

// time, easing, transitionProperty and count parsing as at run time (lapis/src/styling/style-value.ts); their error messages become MotionError here
function must<T>(r: T | string): T {
  return typeof r === "string" ? bad(r) : r;
}
export function parseTime(v: Literal): number {
  return must<number>(timeOf(v));
}
export function parseEasing(v: Literal, springOk = true): Easing {
  const e = must<number[]>(easingOf(v, springOk));
  return { code: e[0]!, p: e.slice(1) };
}

/** Easing number and parameters to cubic bezier (springs in keyframes act as ease-out). */
export function curveOf(code: number, p: readonly number[]): readonly number[] {
  if (code === EASE_BEZIER) return p.slice(0, 4);
  if (code === EASE_SPRING) return EASE_CURVES[2]!;
  return EASE_CURVES[code] ?? EASE_CURVES[EASE_CSS]!;
}

// ───────── Keyframes ─────────

// translate value: numbers are px; strings px / rem (16 px/rem) / % (own size)
function translateValue(v: Literal, what: string): { v: number; rel: boolean } {
  if (typeof v === "number") return { v, rel: false };
  if (typeof v !== "string") return bad(`${what}: expected a number (px) or a string with a unit`);
  const m = /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))(px|rem|%)?\s*$/.exec(v);
  if (!m || (m[2] === undefined && Number(m[1]) !== 0)) return bad(`${what}: '${v}' is not a length (px, rem or %)`);
  const n = Number(m[1]);
  if (m[2] === "%") return { v: n / 100, rel: true };
  return { v: m[2] === "rem" ? n * 16 : n, rel: false };
}

function angleValue(v: Literal, what: string): number {
  if (typeof v === "number") return v;
  const m = typeof v === "string" ? /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))(deg|rad|turn)?\s*$/.exec(v) : null;
  if (!m) return bad(`${what}: '${String(v)}' is not an angle (deg, rad, turn)`);
  const n = Number(m[1]);
  return m[2] === "rad" ? (n * 180) / Math.PI : m[2] === "turn" ? n * 360 : n;
}

function numValue(v: Literal, what: string, pct = false): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const s = v.trim();
    if (NUM.test(s)) return Number(s);
    if (pct && /^-?(?:\d+(?:\.\d*)?|\.\d+)%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  }
  return bad(`${what}: '${String(v)}' is not a number`);
}

// CSS transform strings (recognized only in theme keyframes, the Tailwind theme style): translate / translateX / translateY / scale / scaleX / scaleY / rotate
function transformString(s: string, put: (name: string, v: Literal) => void): void {
  const re = /\s*([a-zA-Z0-9]+)\(([^)]*)\)\s*/y;
  let i = 0;
  if (s.trim() === "none") return;
  while (i < s.length) {
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) return bad(`transform: cannot parse '${s}'`);
    const fn = m[1]!;
    const args = m[2]!.split(/\s*,\s*/).map((x) => x.trim());
    if (fn === "translate" || fn === "translate3d") {
      put("translateX", args[0]);
      if (args[1] !== undefined) put("translateY", args[1]);
    } else if (fn === "translateX" || fn === "translateY" || fn === "scaleX" || fn === "scaleY" || fn === "rotate") put(fn, args[0]);
    else if (fn === "rotateZ") put("rotate", args[0]);
    else if (fn === "scale" || fn === "scale3d") {
      put("scaleX", args[0]);
      put("scaleY", args[1] ?? args[0]);
    } else bad(`transform: '${fn}()' is not supported in keyframes (translate, translateX, translateY, scale, scaleX, scaleY, rotate)`);
    i = re.lastIndex;
  }
}

function selectorOffsets(sel: string): number[] {
  return String(sel).split(",").map((x): number => {
    const t = x.trim();
    if (t === "from") return 0;
    if (t === "to") return 1;
    const m = /^(\d+(?:\.\d*)?|\.\d+)%$/.exec(t);
    if (m && Number(m[1]) <= 100) return Number(m[1]) / 100;
    if (NUM.test(t) && Number(t) >= 0 && Number(t) <= 1) return Number(t);
    return bad(`keyframe selector '${t}' (from, to, a percentage, or "0%, 100%")`);
  });
}

/**
 * Keyframes object (`{ from: {…}, "50%": {…}, to: {…} }`, the Reanimated 4 / CSS style; themes also accept the Tailwind style: string values, transform as a CSS transform string) to
 * { tracks: [{ prop, flags, keys: [{ offset, value, curve: [x1, y1, x2, y2] | null }] }] }. cssStrings: accept transform strings (theme).
 */
export function normalizeKeyframes(def: Literal, cssStrings = false): Keyframes {
  if (typeof def !== "object" || def === null || Array.isArray(def)) return bad("keyframes must be an object like { from: { opacity: 0 }, to: { opacity: 1 } }");
  const by = new Map<number, Map<number, { value: number; curve: readonly number[] | null }>>(); // prop → Map(offset → { value, curve })
  const relOf = new Map<number, boolean>();
  const add = (prop: number, offset: number, value: number, rel: boolean, curve: readonly number[] | null): void => {
    let keys = by.get(prop);
    if (keys === undefined) {
      keys = new Map();
      by.set(prop, keys);
    }
    // a zero has no unit: only the other values decide between lengths and percentages
    const r = relOf.get(prop);
    if (r !== undefined && r !== rel && value !== 0) bad(`keyframes: '${prop === P_X ? "translateX" : "translateY"}' mixes percentages and lengths`);
    if (value !== 0) relOf.set(prop, rel);
    keys.set(offset, { value, curve });
  };
  const defs = def as LiteralObject;
  const sels = Object.keys(defs);
  if (sels.length === 0) bad("keyframes: empty");
  for (const sel of sels) {
    const frame = defs[sel];
    const offs = selectorOffsets(sel);
    if (typeof frame !== "object" || frame === null || Array.isArray(frame)) return bad(`keyframes['${sel}'] must be an object`);
    const fr = frame as LiteralObject;
    let curve: readonly number[] | null = null;
    const tf = fr["animationTimingFunction"] ?? fr["animation-timing-function"] ?? fr["easing"];
    if (tf !== undefined) {
      const e = parseEasing(tf, false);
      curve = curveOf(e.code, e.p);
    }
    for (const off of offs) {
      const put = (name: string, v: Literal): void => {
        const what = `keyframes['${sel}'].${name}`;
        switch (name) {
          case "opacity": add(P_OPACITY, off, numValue(v, what, true), false, curve); return;
          case "translateX": { const t = translateValue(v, what); add(P_X, off, t.v, t.rel, curve); return; }
          case "translateY": { const t = translateValue(v, what); add(P_Y, off, t.v, t.rel, curve); return; }
          case "scale": { const n = numValue(v, what, true); add(P_SX, off, n, false, curve); add(P_SY, off, n, false, curve); return; }
          case "scaleX": add(P_SX, off, numValue(v, what, true), false, curve); return;
          case "scaleY": add(P_SY, off, numValue(v, what, true), false, curve); return;
          case "rotate": case "rotateZ": add(P_ROTATE, off, angleValue(v, what), false, curve); return;
        }
        bad(`${what}: not supported in keyframes`);
      };
      for (const k of Object.keys(fr)) {
        const v = fr[k];
        if (k === "animationTimingFunction" || k === "animation-timing-function" || k === "easing") continue;
        if (COLOR_PROPS.has(k)) bad(`keyframes['${sel}'].${k}: color keyframes are not supported yet (keyframe values are offsets on the compositor's channels; animate colors with a transition)`);
        if (k === "transform") {
          if (typeof v === "string") {
            if (!cssStrings) bad(`keyframes['${sel}'].transform: CSS transform strings are not supported here; write the components (translateX, rotate, scale …) or an array [{ rotate: "45deg" }]`);
            transformString(v, put);
          } else if (Array.isArray(v)) {
            for (const it of v as readonly Literal[]) {
              // each item is an object with one key (an array of one element counts as { "0": … }, as Object.keys sees it)
              if (Array.isArray(it)) {
                const arr = it as readonly Literal[];
                if (arr.length !== 1) bad(`keyframes['${sel}'].transform: each item is an object with one key`);
                put("0", arr[0]);
                continue;
              }
              const item = typeof it === "object" && it !== null ? (it as LiteralObject) : undefined;
              const ks = item !== undefined ? Object.keys(item) : [];
              if (item === undefined || ks.length !== 1) return bad(`keyframes['${sel}'].transform: each item is an object with one key`);
              put(ks[0]!, item[ks[0]!]);
            }
          } else bad(`keyframes['${sel}'].transform: expected an array`);
          continue;
        }
        put(k, v);
      }
    }
  }
  const tracks: KeyframeTrack[] = [];
  for (const prop of [P_X, P_Y, P_SX, P_SY, P_OPACITY, P_ROTATE]) {
    const m = by.get(prop);
    if (!m) continue;
    if (!m.has(0)) m.set(0, { value: identityOf(prop), curve: null });
    if (!m.has(1)) m.set(1, { value: identityOf(prop), curve: null });
    const keys = [...m.entries()].sort((a, b) => a[0] - b[0]).map(([offset, k]): KeyframeKey => ({ offset, value: k.value, curve: k.curve }));
    const rel = relOf.get(prop) === true;
    tracks.push({ prop, flags: rel ? (prop === P_Y ? REL_HEIGHT : REL_WIDTH) : 0, keys });
  }
  if (tracks.length === 0) bad("keyframes: no animatable property (opacity, translateX, translateY, scale, scaleX, scaleY, rotate)");
  return { tracks };
}

/** Keyframes (result of normalizeKeyframes) to the numbers at the end of the style table: [track count, per track: property, flags, frame count, per frame: offset, value, has curve, x1, y1, x2, y2]. */
export function serializeKeyframes(kf: Keyframes): number[] {
  const out: number[] = [kf.tracks.length];
  for (const t of kf.tracks) {
    out.push(t.prop, t.flags, t.keys.length);
    for (const k of t.keys) out.push(k.offset, k.value, k.curve ? 1 : 0, ...(k.curve ?? [0, 0, 0, 0]));
  }
  return out;
}

/**
 * Theme animation shorthand (Tailwind: `"wiggle 1s ease-in-out infinite"`) to { name, duration, delay, ease, p, iterations, direction, fill }.
 * The first time is the duration, the second the delay; missing parts take the CSS initial values (delay 0, 1 iteration, normal, none, ease).
 */
export function parseAnimationShorthand(s: Literal): Animation {
  if (typeof s !== "string") return bad("an animation is a string like \"wiggle 1s ease-in-out infinite\"");
  // do not split at spaces inside cubic-bezier(…)
  const toks: string[] = [];
  const re = /\s*([a-z-]+\([^)]*\)|[^\s]+)/gy;
  for (let m = re.exec(s); m !== null; m = re.exec(s)) if (m[1] !== undefined) toks.push(m[1]);
  let name: string | undefined;
  let duration: number | undefined;
  let delay = 0;
  let ease = EASE_CSS;
  let p = [0, 0, 0, 0];
  let iterations = 1;
  let direction = 0;
  let fill = 0;
  for (const t of toks) {
    const dir = DIRECTION[t];
    const fl = FILL[t];
    if (/^(\d+(?:\.\d*)?|\.\d+)(ms|s)$/.test(t)) {
      if (duration === undefined) duration = parseTime(t);
      else delay = parseTime(t);
    } else if (t === "infinite" || NUM.test(t)) iterations = must<number>(parseIterations(t));
    else if (dir !== undefined) direction = dir;
    else if (fl !== undefined && t !== "none") fill = fl;
    else if (/^(linear|ease|ease-in|ease-out|ease-in-out|cubic-bezier\(.*\))$/.test(t)) {
      const e = parseEasing(t, false);
      ease = e.code;
      p = e.p;
    } else if (t === "running" || t === "paused") bad(`'${s}': play states are not supported`);
    else if (name === undefined && /^[A-Za-z_][\w-]*$/.test(t)) name = t;
    else bad(`'${s}': cannot parse '${t}'`);
  }
  if (name === undefined) return bad(`'${s}': no keyframes name`);
  return { name, duration: duration ?? 0, delay, ease, p, iterations, direction, fill };
}
