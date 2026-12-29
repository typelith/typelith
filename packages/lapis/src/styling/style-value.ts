// The one parser of style={{…}} scalars, shared by the runtime (native-style.ts) and, through compiler-contracts.ts, the macros:
// what compiles is what the runtime applies. Written without regular expressions (native binary size). A string result is the
// error, without the property name. Enum names and keyframes depend on the caller's tables and are looked up there.
import { numEnd, parseColor } from "./color.js";
import {
  K_SIZE, K_LEN, K_BOX, K_ABS, K_LH, K_NUM, K_OPACITY, K_ANGLE, K_COLOR, K_ENUM,
  K_WEIGHT, K_FLEX, K_SHADOW, K_TIME, K_TPROP, K_ITER,
  F_NEG,
  M_PX, M_PCT, M_REM, M_VW, M_VH, M_DPX, M_CALC, M_AUTO, M_FIT, M_MIN, M_MAX,
} from "../generated/style-fields.js";

export type Scalar = [mode: number, value: number];

function spaceAt(s: string, i: number): boolean {
  return i < s.length && s.substring(i, i + 1).trim() === "";
}

function hasSpace(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (spaceAt(s, i)) return true;
  return false;
}

/** The linear combination inside calc(…): [px, % as a ratio, vw ratio, vh ratio, rem in reference pixels]; undefined when it is not one. */
export function calcTerms(inner: string): number[] | undefined {
  const c = [0, 0, 0, 0, 0];
  const n = inner.length;
  const skip = (i: number): number => {
    while (spaceAt(inner, i) || inner.charCodeAt(i) === 95) i++;
    return i;
  };
  let terms = 0;
  for (let i = skip(0); i < n; i = skip(i)) {
    let sign = 1;
    const op = inner.charCodeAt(i);
    if (op === 43 || op === 45) {
      sign = op === 45 ? -1 : 1;
      i = skip(i + 1);
    } else if (terms > 0) return undefined;
    const e = numEnd(inner, i);
    if (e === i || inner.charCodeAt(i) === 45 || inner.charCodeAt(i) === 43) return undefined;
    const num = sign * parseFloat(inner.substring(i, e));
    let u = e;
    while (u < n && !spaceAt(inner, u) && inner.charCodeAt(u) !== 95 && inner.charCodeAt(u) !== 43 && inner.charCodeAt(u) !== 45) u++;
    const unit = inner.substring(e, u);
    if (unit === "px") c[0]! += num;
    else if (unit === "%") c[1]! += num / 100;
    else if (unit === "rem") c[4]! += num * 16;
    else if (unit === "vw" || unit === "dvw" || unit === "svw" || unit === "lvw") c[2]! += num / 100;
    else if (unit === "vh" || unit === "dvh" || unit === "svh" || unit === "lvh") c[3]! += num / 100;
    else if (unit !== "" || num !== 0) return undefined;
    i = u;
    terms++;
  }
  return terms === 0 ? undefined : c;
}

/** One unit is that unit's mode; several go to the calc table through `calc`. */
function calcValue(inner: string, flags: number, calc: (terms: number[]) => number): Scalar | string {
  const c = calcTerms(inner);
  if (c === undefined) return "calc() takes a sum of px, %, vw, vh and rem terms";
  let used = 0;
  for (const x of c) if (x !== 0) used++;
  if (used > 1) return [M_CALC, calc(c)];
  if (c[1] !== 0) return checked(M_PCT, c[1]! * 100, flags);
  if (c[2] !== 0) return checked(M_VW, c[2]! * 100, flags);
  if (c[3] !== 0) return checked(M_VH, c[3]! * 100, flags);
  if (c[4] !== 0) return checked(M_REM, c[4]! / 16, flags);
  return checked(M_PX, c[0]!, flags);
}

function checked(mode: number, v: number, flags: number): Scalar | string {
  if (v < 0 && (flags & F_NEG) === 0) return "cannot be negative";
  return [mode, v];
}

function numberValue(kind: number, flags: number, n: number): Scalar | string {
  if (!Number.isFinite(n)) return String(n) + " is not a finite number";
  if (kind === K_COLOR) {
    if (n < 0 || n > 0xffffffff || Math.floor(n) !== n) return String(n) + " is not a color (0xRRGGBBAA)";
    return [M_PX, n];
  }
  if (kind === K_ENUM || kind === K_SHADOW) return "expected a string";
  if (kind === K_WEIGHT && !(n >= 1 && n <= 1000)) return "fontWeight " + String(n) + " is outside 1–1000";
  if (kind === K_OPACITY && !(n >= 0 && n <= 1)) return "opacity " + String(n) + " is outside 0–1";
  return checked(M_PX, n, flags);
}

/** A duration or delay in milliseconds: a number, "300ms" or "0.3s". */
export function parseTime(value: unknown): number | string {
  let ms = -1;
  if (typeof value === "number") ms = value;
  else if (typeof value === "string") {
    const s = value.trim();
    const e = numEnd(s, 0);
    if (e > 0 && s.charCodeAt(0) !== 45 && s.charCodeAt(0) !== 43) {
      const u = s.substring(e);
      const n = parseFloat(s.substring(0, e));
      if (u === "ms") ms = n;
      else if (u === "s") ms = n * 1000;
    }
    if (ms < 0) return "'" + value + "' is not a time (a number of milliseconds, \"300ms\" or \"0.3s\")";
  } else return "expected a number (milliseconds) or a string like \"300ms\"";
  if (!(ms >= 0) || ms === Infinity) return String(ms) + " is not a non-negative time";
  return ms;
}

// transitionProperty names (CSS and camel-case spellings) and their bits: 1 colors, 2 opacity, 4 shadow, 8 transform, 16 size
const T_NAMES =
  "all:31 none:0 opacity:2 transform:8 translate:8 rotate:8 scale:8 translateX:8 translateY:8 scaleX:8 scaleY:8 top:8 left:8 right:8 bottom:8 inset:8 width:16 height:16 color:1 background-color:1 backgroundColor:1 border-color:1 borderColor:1 colors:1 outline-color:1 outlineColor:1 fill:1 stroke:1 box-shadow:4 boxShadow:4 shadow:4";

/** transitionProperty: a name, a comma-separated list or an array of names → the transition bits. */
export function parseTransitionProperty(value: unknown): number | string {
  const names: string[] = [];
  if (typeof value === "string") {
    for (const p of value.split(",")) names.push(p.trim());
  } else if (Array.isArray(value)) {
    for (const p of value as unknown[]) {
      if (typeof p !== "string") return "expected property names (strings)";
      names.push((p as string).trim());
    }
  } else return "expected a property name, a comma-separated list or an array of names";
  const known = T_NAMES.split(" ");
  let bits = 0;
  for (const n of names) {
    const hit = known.find(k => k.substring(0, k.indexOf(":")) === n);
    if (hit === undefined) return "'" + n + "' cannot be transitioned (supported: " + known.map(k => k.substring(0, k.indexOf(":"))).join(", ") + ")";
    bits = bits | parseInt(hit.substring(n.length + 1));
  }
  return bits;
}

/**
 * A timing function → [code, four parameters]: 0 linear, 1 ease-in, 2 ease-out, 3 ease-in-out, 4 ease, 5 cubic-bezier(x1, y1, x2, y2)
 * (commas or spaces; x in 0..1), 6 spring (the first parameter is the bounce). `springOk` is false for keyframe animations.
 */
export function parseEasing(value: unknown, springOk: boolean): number[] | string {
  if (typeof value !== "string") return "expected a timing function string (\"ease\", \"linear\", \"cubic-bezier(…)\" …)";
  const s = value.trim();
  if (s === "linear") return [0, 0, 0, 0, 0];
  if (s === "ease-in") return [1, 0, 0, 0, 0];
  if (s === "ease-out") return [2, 0, 0, 0, 0];
  if (s === "ease-in-out") return [3, 0, 0, 0, 0];
  if (s === "ease") return [4, 0, 0, 0, 0];
  if (s.startsWith("cubic-bezier(") && s.endsWith(")")) {
    const out = [5];
    let word = "";
    for (let i = 13; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c !== 44 && i < s.length - 1 && !spaceAt(s, i)) word += s.substring(i, i + 1);
      else if (word !== "") {
        out.push(Number(word));
        word = "";
      }
    }
    if (out.length !== 5 || !out.every(x => Number.isFinite(x))) return "'" + s + "': cubic-bezier takes four numbers";
    if (!(out[1]! >= 0 && out[1]! <= 1 && out[3]! >= 0 && out[3]! <= 1)) return "'" + s + "': the x values of cubic-bezier must be in 0..1";
    return out;
  }
  // Presets: spring is the Motion library's default bounce; smooth / snappy / bouncy are SwiftUI's
  let bounce = -1;
  if (s === "spring") bounce = 0.25;
  else if (s === "spring-smooth") bounce = 0;
  else if (s === "spring-gentle") bounce = 0.05;
  else if (s === "spring-snappy") bounce = 0.15;
  else if (s === "spring-bouncy") bounce = 0.3;
  // spring() is a spring without bounce, as the class ease-[spring()] has always resolved it
  else if (s.startsWith("spring(") && s.endsWith(")")) bounce = Number(s.substring(7, s.length - 1));
  else if (s.startsWith("step")) return "'" + s + "': steps() is not supported";
  else return "'" + s + "' is not a supported timing function (linear, ease, ease-in, ease-out, ease-in-out, cubic-bezier(…), spring, spring(bounce))";
  if (!springOk) return "'" + s + "': springs are only for transitions (keyframe animations take linear / ease / cubic-bezier)";
  if (!(bounce >= 0 && bounce < 1)) return "'" + s + "': the spring's bounce must be in 0..1";
  return [6, bounce, 0, 0, 0];
}

/** animationIterationCount: a positive number, or "infinite" (→ 0). */
export function parseIterations(value: unknown): number | string {
  if (value === "infinite") return 0;
  let n = -1;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    const s = value.trim();
    if (s !== "" && numEnd(s, 0) === s.length) n = parseFloat(s);
  }
  if (!(n > 0) || n === Infinity) return "'" + String(value) + "': the iteration count is a positive number or \"infinite\"";
  return n;
}

/** One property's value by kind, except enum names, keyframes, easing, flex and transform. */
export function parseScalar(kind: number, flags: number, value: unknown, calc: (terms: number[]) => number): Scalar | string {
  if (kind === K_TIME || kind === K_TPROP || kind === K_ITER) {
    const v = kind === K_TIME ? parseTime(value) : kind === K_TPROP ? parseTransitionProperty(value) : parseIterations(value);
    return typeof v === "string" ? v : [M_PX, v];
  }
  if (typeof value === "number") return numberValue(kind, flags, value);
  if (typeof value !== "string") return "expected a number or a string";
  const s = value.trim();
  if (kind === K_COLOR) {
    const c = parseColor(s);
    if (c < 0) return "'" + value + "' is not a supported color (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba(), transparent / black / white, or 0xRRGGBBAA)";
    return [M_PX, c];
  }
  if (kind === K_WEIGHT) {
    if (s === "normal") return [M_PX, 400];
    if (s === "bold") return [M_PX, 700];
  }
  if (kind === K_SHADOW) {
    if (s === "none") return [M_PX, 0];
    return "the boxShadow shorthand string is not supported (write shadowColor / shadowOffsetX / shadowOffsetY / shadowBlur / shadowSpread)";
  }
  if (s.startsWith("calc(") && s.endsWith(")")) {
    if (kind !== K_SIZE && kind !== K_LEN && kind !== K_BOX) return "calc() is only supported for sizes, insets, padding, margin and gap";
    return calcValue(s.substring(5, s.length - 1), flags, calc);
  }
  if (hasSpace(s)) return "'" + value + "': CSS shorthand strings are not supported (write one value, or the longhand properties)";
  if (kind === K_SIZE || kind === K_LEN) {
    if (s === "auto" || (kind === K_LEN && s === "none")) return [M_AUTO, 0];
    if (kind === K_SIZE && s === "fit-content") return [M_FIT, 0];
    if (kind === K_SIZE && s === "min-content") return [M_MIN, 0];
    if (kind === K_SIZE && s === "max-content") return [M_MAX, 0];
  }
  const end = numEnd(s, 0);
  if (end === 0 || s.charCodeAt(0) === 43) return "'" + value + "' is not a supported value";
  const n = parseFloat(s.substring(0, end));
  const u = s.substring(end);
  if (kind === K_LH && u === "") return checked(M_PCT, n * 100, flags);
  if (kind === K_ANGLE) {
    if (u === "" || u === "deg") return checked(M_PX, n, flags);
    if (u === "rad") return checked(M_PX, (n * 180) / Math.PI, flags);
    if (u === "turn") return checked(M_PX, n * 360, flags);
    return "rotate takes degrees (a number or deg / rad / turn)";
  }
  if (kind === K_OPACITY) {
    if (u === "%") return numberValue(kind, flags, n / 100);
    if (u === "") return numberValue(kind, flags, n);
    return "opacity is a number 0–1 or a percentage";
  }
  if (kind === K_NUM || kind === K_WEIGHT || kind === K_FLEX) {
    if (u === "") return numberValue(kind, flags, n);
    return "'" + value + "': expected a number";
  }
  if (u === "em") return "em is not supported (use rem, or px)";
  if (u === "" && n !== 0) return "'" + value + "': a length string needs a unit (or write a number for px)";
  if (u === "" || u === "px") return checked(M_PX, n, flags);
  if (u === "rem") return checked(M_REM, n, flags);
  if (u === "dpx") return checked(M_DPX, n, flags);
  if (kind === K_ABS) return "only px, rem and dpx here";
  if (u === "%") return checked(M_PCT, n, flags);
  if (kind === K_LH) return "lineHeight takes px, rem, dpx, a percentage or a unitless factor";
  if (u === "vw" || u === "dvw" || u === "svw" || u === "lvw") return checked(M_VW, n, flags);
  if (u === "vh" || u === "dvh" || u === "svh" || u === "lvh") return checked(M_VH, n, flags);
  return "'" + value + "' is not a supported value";
}

/** The functions of a transform string, as style name and argument (a number, or a string with its unit); `none` is the identity. */
export function parseTransformFunctions(value: string): [name: string, argument: number | string][] | string {
  const list: [string, number | string][] = [];
  let rest = value.trim();
  if (rest === "none") return [["translateX", 0], ["translateY", 0], ["rotate", 0], ["scale", 1]];
  while (rest.length > 0) {
    const open = rest.indexOf("("), close = rest.indexOf(")");
    if (open < 1 || close <= open) return "expected translateX, translateY, rotate, scale, scaleX or scaleY functions";
    const name = transformName(rest.substring(0, open));
    if (name === undefined) return "'" + rest.substring(0, open) + "' is not supported; use translateX, translateY, rotate, scale, scaleX or scaleY";
    const raw = rest.substring(open + 1, close).trim(), end = numEnd(raw, 0);
    list.push([name, end > 0 && end === raw.length ? parseFloat(raw) : raw]);
    rest = rest.substring(close + 1).trim();
  }
  return list;
}
/** The style name of a transform function or of a key of a transform item. */
export function transformName(key: string): string | undefined {
  if (key === "rotateZ") return "rotate";
  return key === "translateX" || key === "translateY" || key === "rotate" || key === "scale" || key === "scaleX" || key === "scaleY" ? key : undefined;
}

/** The flex shorthand → grow, shrink and basis. */
export function parseFlex(value: unknown): Scalar[] | string {
  let g = -1;
  if (typeof value === "number") g = value;
  else if (typeof value === "string") {
    const s = value.trim();
    if (s === "auto" || s === "none" || s === "initial") {
      return [[M_PX, s === "auto" ? 1 : 0], [M_PX, s === "none" ? 0 : 1], [M_AUTO, 0]];
    }
    const e = numEnd(s, 0);
    if (e === s.length && e > 0) g = parseFloat(s);
    else return "the flex shorthand string is not supported (write a number, \"auto\", \"none\", \"initial\", or flexGrow / flexShrink / flexBasis)";
  } else return "expected a number or a string";
  if (!(g >= 0) || g === Infinity) return "flex must be a non-negative number";
  return [[M_PX, g], [M_PX, 1], [M_PCT, 0]];
}
