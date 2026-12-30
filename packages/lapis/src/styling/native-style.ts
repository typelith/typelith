import { parseEasing, parseFlex, parseScalar, parseTransformFunctions, transformName, type Scalar } from "./style-value.js";
export { parseColor } from "./color.js";
// Run-time half of style={…}: the transform (transform.mjs of lapis-compiler) resolves literals at compile time into
// setStyleValue(node, property number, mode, value); values of variables and style={object} (variables, objects returned by functions, RN style arrays, literals with spread) are resolved here.
// Value parsing is in style-value.ts, shared with the macro at compile time; generated code passes the property table through styleTable:
//   - numbers are px (angles in degrees, opacity / factors plain), strings carry units (% rem vw vh dpx, calc(…)) or are keywords / enums / colors;
//   - aliases expand by RN priority (more specific wins; within a level the later name in name order wins, since object property order differs between ts2c and V8, as with spread);
//   - unknown names and unsupported values (CSS string shorthands, etc.) are ignored with one line on stderr (once per message).
// A node's style is written property by property (the host's setStyleValue): only the fields of that property are recomputed (NodeStyle), only changed fields are sent, and fields with no value send "remove" (mode 0).
import { setStyleValue } from "../host/native/session.js";
import { styleCalc } from "../host/native/session.js";
import {
  K_ENUM, K_FLEX, K_TRANSFORM, K_EASING, K_ANIMNAME,
  F_NOSPRING,
  P_TEASE, P_TEASE_ARGS, P_AEASE_ARGS,
  M_PX,
  SPEC, PROPS,
} from "../generated/style-fields.js";

class StyleTable {
  readonly index = new Map<string, number>();
  readonly enumNames: string[] = [];
  constructor(names: string, readonly spec: number[], enums: string, readonly enumCodes: number[]) {
    let k = 0;
    for (const n of names.split(" ")) this.index.set(n, k++);
    for (const n of enums.split(" ")) this.enumNames.push(n);
  }
}

// Parse result (one item) and scratch space (object form: property number to level / mode / value)
class Scratch {
  readonly lvl: number[] = [];
  readonly mode: number[] = [];
  readonly val: number[] = [];
  touched: number[] = [];
  constructor() {
    for (let p = 0; p < PROPS; p++) {
      this.lvl.push(-1);
      this.mode.push(0);
      this.val.push(0);
    }
  }
}

let table: StyleTable | null = null;
let scratch: Scratch | null = null;
let warned: Map<string, number> | null = null;

/** Called by generated code at startup (runtimeTable of style-props.mjs): names, SPEC numbers per name, enum names, enum values. */
export function styleTable(names: string, spec: number[], enumNames: string, enumCodes: number[]): void {
  table = new StyleTable(names, spec, enumNames, enumCodes);
}

/** Handwritten h()/renderNative users need defaults; never overwrite a program's generated enum/keyframe table. */
export function ensureStyleTable(names: string, spec: number[], enumNames: string, enumCodes: number[]): void {
  if (table === null) styleTable(names, spec, enumNames, enumCodes);
}

function warn(msg: string): void {
  if (warned === null) warned = new Map<string, number>();
  const w = warned!;
  if (w.has(msg)) return;
  w.set(msg, 1);
  console.error("lapis: " + msg + " (ignored)");
}

const calcOf = (c: number[]): number => styleCalc(c[0]!, c[1]!, c[2]!, c[3]!, c[4]!);

/** Parse one scalar (style-value.ts); enum names and keyframes come from the generated table. A string result describes an invalid input. */
function parseValue(kind: number, flags: number, e: number, value: unknown): Scalar | string {
  if (kind === K_ANIMNAME) {
    if (typeof value === "number") {
      if (value === 0 || (value >= 16 && Math.floor(value) === value)) return [M_PX, value];
      return "expected keyframes (keyframes({…}), a theme keyframes name, or \"none\")";
    }
    if (typeof value !== "string") return "a keyframes object must be a literal in style={{…}} or made with keyframes({…}) from \"lapis\"";
  } else if (kind !== K_ENUM || typeof value !== "string") return parseScalar(kind, flags, value, calcOf);
  // names of theme keyframes and "none": treated as its enum in the table
  const t = table;
  if (t === null) return "no style table";
  const s = value.trim();
  const start = t.spec[e * SPEC + 3]!;
  const count = t.spec[e * SPEC + 4]!;
  for (let k = start; k < start + count; k++) if (t.enumNames[k] === s) return [M_PX, t.enumCodes[k]!];
  return "'" + value + "' is not one of its keywords";
}


function scratchOf(): Scratch {
  if (scratch === null) scratch = new Scratch();
  return scratch!;
}
/** Forget what a scratch holds (only the touched slots are dirty). */
function clearScratch(sc: Scratch): void {
  for (const p of sc.touched) sc.lvl[p] = -1;
  sc.touched = [];
}

function put(sc: Scratch, prop: number, level: number, mode: number, v: number): void {
  if (sc.lvl[prop]! < 0) sc.touched.push(prop);
  if (level >= sc.lvl[prop]!) {
    sc.lvl[prop] = level;
    sc.mode[prop] = mode;
    sc.val[prop] = v;
  }
}


// unsupported animation properties (string shorthands are not supported; the compositor cannot pause)
const ANIMATION_NAMES = " transition animation animationPlayState ";

/** Parse the compiler's transform subset atomically, reusing scalar unit rules. */
function transformString(sc: Scratch, t: StyleTable, value: string): string | undefined {
  const pending = new Scratch(), list = parseTransformFunctions(value);
  if (typeof list === "string") return list;
  for (const [key, scalar] of list) {
    const entry = t.index.get(key);
    if (entry === undefined) return "no style table entry for " + key;
    const b = entry * SPEC;

    const parsed = parseValue(t.spec[b + 1]!, t.spec[b + 2]!, entry, scalar);
    if (typeof parsed === "string") return parsed;
    for (let k = 0; k < t.spec[b + 5]!; k++) put(pending, t.spec[b + 6 + k]!, 0, parsed[0], parsed[1]);
  }
  for (const prop of pending.touched) put(sc, prop, 0, pending.mode[prop]!, pending.val[prop]!);
  return undefined;
}

function resolveEntry(sc: Scratch, t: StyleTable, name: string, value: unknown, levelOverride: number): void {
  const e = t.index.get(name);
  if (e === undefined) {
    if (ANIMATION_NAMES.indexOf(" " + name + " ") >= 0) {
      warn("style." + name + (name === "animationPlayState" ? ": not supported (the compositor has no pause)" : ": the shorthand string is not supported (write the longhand properties)"));
    }
    else warn("style: unknown property '" + name + "'");
    return;
  }
  const b = e * SPEC;
  const level = levelOverride >= 0 ? levelOverride : t.spec[b]!;
  const kind = t.spec[b + 1]!;
  const flags = t.spec[b + 2]!;
  const np = t.spec[b + 5]!;
  if (kind === K_TRANSFORM) {
    if (typeof value === "string") {
      const error = transformString(sc, t, value);
      if (error !== undefined) warn("style.transform: " + error);
      return;
    }
    if (!Array.isArray(value)) {
      warn("style.transform: expected a CSS transform string or an internal transform array");
      return;
    }
    for (const it of value as unknown[]) {
      if (it === null || typeof it !== "object" || Array.isArray(it)) {
        warn("style.transform: each item is an object with one key");
        continue;
      }
      for (const [k, v] of Object.entries(it as object)) {
        const key = transformName(k);
        if (key === undefined) {
          warn("style.transform: '" + k + "' is not supported");
          continue;
        }
        resolveEntry(sc, t, key, v, 0);
      }
    }
    return;
  }
  if (kind === K_FLEX) {
    const parsed = parseFlex(value);
    if (typeof parsed === "string") {
      warn("style.flex: " + parsed);
      return;
    }
    for (let k = 0; k < np; k++) put(sc, t.spec[b + 6 + k]!, level, parsed[k]![0], parsed[k]![1]);
    return;
  }
  if (kind === K_EASING) {
    const parsed = parseEasing(value, (flags & F_NOSPRING) === 0);
    if (typeof parsed === "string") {
      warn("style." + name + ": " + parsed);
      return;
    }
    const p0 = t.spec[b + 6]!;
    const args = p0 === P_TEASE ? P_TEASE_ARGS : P_AEASE_ARGS;
    put(sc, p0, level, M_PX, parsed[0]!);
    for (let k = 0; k < 4; k++) put(sc, args + k, level, M_PX, parsed[k + 1]!);
    return;
  }
  const parsed = parseValue(kind, flags, e, value);
  if (typeof parsed === "string") {
    warn("style." + name + ": " + parsed);
    return;
  }
  for (let k = 0; k < np; k++) put(sc, t.spec[b + 6 + k]!, level, parsed[0], parsed[1]);
}

// Higher specificity wins. At equal specificity the last name in lexical order wins.
class Writer {
  constructor(readonly name: string, readonly level: number, readonly mode: number, readonly value: number) {}
}
export class NodeStyle {
  private readonly fields = new Map<string, number[]>();
  private readonly writers = new Map<number, Writer[]>();
  set(node: number, name: string, value: unknown): boolean {
    if (table === null) return false;
    const sc = scratchOf();
    clearScratch(sc);
    // Motion values already own a compositor channel. Only keyframes and arrays go through object parsing.
    if (value !== undefined && value !== null && (typeof value !== "object" || Array.isArray(value) || name === "animationName")) {
      resolveEntry(sc, table, name, value, -1);
      if (!sc.touched.length && !(name === "transform" && (Array.isArray(value) ? !value.length : typeof value === "string" && !value.trim()))) return false;
    }
    const affected = new Set(this.fields.get(name) ?? []);
    if (sc.touched.length) this.fields.set(name, sc.touched);
    else this.fields.delete(name);
    for (const field of sc.touched) affected.add(field);
    const cleared: number[] = [];
    for (const field of [...affected].sort((a,b) => a - b)) {
      const list = this.writers.get(field) ?? [];
      const previous = list[0];
      const index = list.findIndex(w => w.name === name);
      if (index >= 0) list.splice(index, 1);
      if (sc.lvl[field]! >= 0) {
        list.push(new Writer(name, sc.lvl[field]!, sc.mode[field]!, sc.val[field]!));
        list.sort((a,b) => b.level - a.level || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
      }
      const winner = list[0];
      if (winner === undefined) { this.writers.delete(field); cleared.push(field); }
      else {
        this.writers.set(field, list);
        if (previous?.mode !== winner.mode || previous.value !== winner.value)
          setStyleValue(node, field, winner.mode, winner.value);
      }
    }
    for (const field of cleared) setStyleValue(node, field, 0, 0);
    return true;
  }
}

// ───────── Types (the style property of @lapisui/core/jsx-runtime; a subset of React's CSSProperties) ─────────

/** Absolute length: numbers are px; strings are px / rem / dpx. */
export type AbsLength = number | `${number}px` | `${number}rem` | `${number}dpx`;
/** Angle: numbers are degrees. */
export type Angle = number | `${number}deg` | `${number}rad` | `${number}turn`;
/** One item of an RN transform array (one key each). */
export type TransformItem =
  | { translateX: AbsLength }
  | { translateY: AbsLength }
  | { scale: number }
  | { scaleX: number }
  | { scaleY: number }
  | { rotate: Angle }
  | { rotateZ: Angle };

export type TimingFunction = "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out" | `cubic-bezier(${string})`;
/** Properties of one keyframe: transform components and opacity (color keyframes are not implemented); translation may be a percentage of own size. */
export interface KeyframeProps {
  opacity?: number | `${number}%`;
  translateX?: AbsLength | `${number}%`;
  translateY?: AbsLength | `${number}%`;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: Angle;
  transform?: string | readonly TransformItem[];
  /** easing from this frame to the next */
  animationTimingFunction?: TimingFunction;
}
/** Keyframes object: from / to / "50%" / "0%, 100%" to a frame. */
export type Keyframes = { readonly [selector: string]: KeyframeProps };

export { keyframes } from "#keyframes";
