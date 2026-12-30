// Property table and value parsing of style={{…}}.
//
// Names are CSS camelCase (a subset of React's CSSProperties; same-named RN StyleSheet properties mean the same); each property maps to a group of fields in the style record (FIELDS in style.ts),
// written through the node interface's setStyleValue(node, property number, mode, value) as the node's inline override (applied last when merging, like CSS inline style).
//   - Values: numbers are logical pixels (angles degrees, opacity / factors / grow plain); strings carry units "%" "rem" "vw" "vh" "dpx" (dvw svw lvw as vw, dvh svh lvh as vh),
//     "calc(…)" (linear combinations, as class calc, calcTerms in style.ts), keywords ("auto" "fit-content" …); colors "#rgb" "#rgba" "#rrggbb" "#rrggbbaa",
//     rgb() / rgba(), transparent / black / white, or a number 0xRRGGBBAA; enums are CSS strings.
//   - Axis aliases (RN): paddingHorizontal / paddingVertical, marginHorizontal / marginVertical, CSS logical paddingInline / paddingBlock,
//     marginInline / marginBlock, insetInline / insetBlock, single-corner borderStartStartRadius etc. (left-to-right only, like the axis aliases); whole groups: padding, margin, gap, inset,
//     overflow, scale, flex (a number or auto / none / initial), transform (RN array), boxShadow (only "none").
//     Conflicts follow RN: more specific wins (paddingTop > paddingHorizontal > padding) regardless of order; within a level the later one wins.
//   - CSS string shorthands ("4px 8px", "1px solid …", shadow strings, transform strings) are not supported: a compile error; at run time ignored with one line on stderr (lapis/src/style.ts).
// Literals are resolved here (at compile time) into property numbers and values; variable values and style={object} are resolved at run time (packages/lapis/src/styling/style.ts, given the table by runtimeTable).
import { CURSOR, OVERSCROLL, POSITION, WHITESPACE, OBJECT_FIT, OVERFLOW, ALIGN, JUSTIFY, CONTENT, DISPLAY } from "./style.js";
import { DIRECTION, FILL } from "./motion.js";
import type { Literal } from "./motion.js";

// modes of setStyleValue (as SV_* in crates/lapis/src/ui/style.rs). 0-2 are the px() / pct() modes of style={{}}
import { MODE, KIND, PROPS } from "./generated/style-fields.js";
import { parseColor as runtimeColor, parseEasing, parseFlex, parseScalar } from "@lapisui/core/compiler-contracts";
export { MODE, KIND, PROPS };
const NOSPRING = 2; // flags: easing cannot be a spring (animation easing: only cubic bezier between keyframes)

/** mode and value of setStyleValue */
export interface StyleValue {
  mode: number;
  v: number;
}

/** One name (property or alias): level (0 whole group, 1 axis, 2 single), kind, flags, property numbers */
export interface NameEntry {
  level: number;
  kind: number;
  flags: number;
  props: number[];
}

// enums (CSS string to record value; as ALIGN / JUSTIFY / CONTENT … in style.ts)
// Preserve parser order (also used for the generated runtime table). The first
// spelling of a code is the canonical Web spelling, the rest are aliases.
function flexNames(codes: Record<string, number>, offset = 0): Record<string, number> {
  const names: Record<string, number> = {};
  for (const key of Object.keys(codes)) {
    const code = codes[key]!;
    const value = code + offset;
    if (key === "start" || key === "end") names["flex-" + key] = value;
    const spaced = key === "between" || key === "around" || key === "evenly";
    names[spaced ? "space-" + key : key] = value;
    if (code === 0 && key !== "normal") names["normal"] = value;
  }
  return names;
}
const OVERFLOW_E = { visible: OVERFLOW.visible, auto: OVERFLOW.auto, scroll: OVERFLOW.auto, hidden: OVERFLOW.hidden, clip: OVERFLOW.hidden };
// cursor name → its index in CURSOR (a loop: the native macro build has no Object.fromEntries, TS2550)
const CURSOR_INDEX: Record<string, number> = {};
CURSOR.forEach((name, index) => { CURSOR_INDEX[name] = index; });
export const ENUMS: Record<string, Record<string, number>> = {
  display: { block: DISPLAY.block, flex: DISPLAY.flex, none: DISPLAY.none },
  flexDirection: { row: 0, column: 1 },
  alignItems: flexNames(ALIGN),
  alignSelf: { auto: 0, ...flexNames(ALIGN, 1) },
  justifyContent: flexNames(JUSTIFY),
  alignContent: flexNames(CONTENT),
  flexWrap: { nowrap: 0, wrap: 1 },
  position: POSITION,
  overscrollBehaviorX: OVERSCROLL,
  overscrollBehaviorY: OVERSCROLL,
  overflowX: OVERFLOW_E,
  overflowY: OVERFLOW_E,
  whiteSpace: WHITESPACE,
  textOverflow: { clip: 0, ellipsis: 1 },
  objectFit: OBJECT_FIT,
  containerType: { normal: 0, "inline-size": 1 },
  fieldSizing: { fixed: 0, content: 1 },
  // end: native pins the scroll end (Rust scroll anchoring); the browser has no such value and keeps auto
  overflowAnchor: { auto: 0, none: 1, end: 2 },
  animationDirection: DIRECTION,
  animationFillMode: FILL,
  pointerEvents: { auto: 0, none: 1 },
  visibility: { visible: 0, hidden: 1 },
  cursor: CURSOR_INDEX,
  userSelect: { auto: 0, none: 1, text: 2, all: 3 },
};

// property numbers (the prop of setStyleValue) to [name, kind, flags, fields it lands in (for reports and tests)]
export const PROP: Record<string, number> = {};
PROPS.forEach((p, i) => {
  PROP[p[0]] = i;
});

// name to { level (0 whole group, 1 axis, 2 single), kind, flags, props }. An alias has the kind of the properties it expands to
const ALIAS: readonly (readonly [string, number, readonly string[]])[] = [
  ["padding", 0, ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"]],
  ["paddingHorizontal", 1, ["paddingLeft", "paddingRight"]],
  ["paddingVertical", 1, ["paddingTop", "paddingBottom"]],
  ["paddingInline", 1, ["paddingLeft", "paddingRight"]],
  ["paddingBlock", 1, ["paddingTop", "paddingBottom"]],
  ["margin", 0, ["marginTop", "marginRight", "marginBottom", "marginLeft"]],
  ["marginHorizontal", 1, ["marginLeft", "marginRight"]],
  ["marginVertical", 1, ["marginTop", "marginBottom"]],
  ["marginInline", 1, ["marginLeft", "marginRight"]],
  ["marginBlock", 1, ["marginTop", "marginBottom"]],
  ["inset", 0, ["top", "right", "bottom", "left"]],
  ["insetInline", 1, ["left", "right"]],
  ["insetBlock", 1, ["top", "bottom"]],
  ["gap", 0, ["rowGap", "columnGap"]],
  ["overscrollBehavior", 0, ["overscrollBehaviorX", "overscrollBehaviorY"]],
  ["overflow", 0, ["overflowX", "overflowY"]],
  ["scale", 0, ["scaleX", "scaleY"]],
  // single-corner radius: CSS logical and RN start / end spellings map to physical corners left-to-right (native has no writing direction, as paddingInline)
  ["borderStartStartRadius", 2, ["borderTopLeftRadius"]],
  ["borderStartEndRadius", 2, ["borderTopRightRadius"]],
  ["borderEndEndRadius", 2, ["borderBottomRightRadius"]],
  ["borderEndStartRadius", 2, ["borderBottomLeftRadius"]],
  ["borderTopStartRadius", 2, ["borderTopLeftRadius"]],
  ["borderTopEndRadius", 2, ["borderTopRightRadius"]],
  ["borderBottomEndRadius", 2, ["borderBottomRightRadius"]],
  ["borderBottomStartRadius", 2, ["borderBottomLeftRadius"]],
  ["borderHorizontalWidth", 1, ["borderLeftWidth", "borderRightWidth"]],
  ["borderVerticalWidth", 1, ["borderTopWidth", "borderBottomWidth"]],
  ["borderInlineWidth", 1, ["borderLeftWidth", "borderRightWidth"]],
  ["borderBlockWidth", 1, ["borderTopWidth", "borderBottomWidth"]],
  ["borderInlineStartWidth", 2, ["borderLeftWidth"]],
  ["borderInlineEndWidth", 2, ["borderRightWidth"]],
  ["borderBlockStartWidth", 2, ["borderTopWidth"]],
  ["borderBlockEndWidth", 2, ["borderBottomWidth"]],
];
export const NAMES: Map<string, NameEntry> = new Map();
PROPS.forEach(([name, kind, flags], i) => {
  if (!name.startsWith("-")) NAMES.set(name, { level: name === "boxShadow" ? 0 : 2, kind, flags, props: [i] });
});
NAMES.get("transitionTimingFunction")!.props = [PROP["transitionTimingFunction"]!, PROP["-ex1"]!, PROP["-ey1"]!, PROP["-ex2"]!, PROP["-ey2"]!];
NAMES.get("animationTimingFunction")!.props = [PROP["animationTimingFunction"]!, PROP["-ax1"]!, PROP["-ay1"]!, PROP["-ax2"]!, PROP["-ay2"]!];
for (const [name, level, to] of ALIAS) {
  const first = NAMES.get(to[0]!)!;
  NAMES.set(name, { level, kind: first.kind, flags: first.flags, props: to.map((t) => PROP[t]!) });
}
NAMES.set("flex", { level: 0, kind: KIND["flex"]!, flags: 0, props: [PROP["flexGrow"]!, PROP["flexShrink"]!, PROP["flexBasis"]!] });
NAMES.set("transform", { level: 0, kind: KIND["transform"]!, flags: 0, props: [] });
// ClipPath (path data, points from the border box) and clipRule have no style field; the hosts route them to their clip
// (native SetClip, Web CSS clip-path: path()). Appended after every other name: the style ids before them keep their numbers.
NAMES.set("clipPath", { level: 0, kind: KIND["clip"]!, flags: 0, props: [] });
NAMES.set("clipRule", { level: 0, kind: KIND["clip"]!, flags: 0, props: [] });
// Unsupported animation property names: the string shorthands transition / animation (string shorthands are not supported) and animationPlayState (the compositor cannot pause).
// Writing them is a compile error (ignored with one line at run time)
export const ANIMATION_NAMES: string[] = ["transition", "animation", "animationPlayState"];
export const ANIMATION_HINT: Record<string, string> = {
  transition: "the transition shorthand string is not supported; write transitionProperty / transitionDuration / transitionTimingFunction / transitionDelay",
  animation: "the animation shorthand string is not supported; write animationName / animationDuration / animationTimingFunction / animationDelay / animationIterationCount / animationDirection / animationFillMode",
  animationPlayState: "animationPlayState is not supported (the compositor has no pause)",
};

export class StyleValueError extends Error {}
function bad(msg: string): never {
  throw new StyleValueError(msg);
}

const K_ENUM = KIND["enum"]!;
const M_PX = MODE["px"]!;

/** CSS color string to 0xRRGGBBAA (undefined if unrecognized): the run time's parser (lapis/src/color.ts), so compile time and run time agree. */
export function parseColor(src: string): number | undefined {
  const c = runtimeColor(src);
  return c < 0 ? undefined : c;
}

/**
 * A property literal to { mode, v } (mode and value of setStyleValue); unsupported throws StyleValueError (message without the property name). Parsing as at run time
 * (lapis/src/styling/style-value.ts); only enums and keyframes are looked up here.
 * calcIndex(c): registers a multi-unit calc in the style table's calc table and returns its index (StyleRegistry.calcIndex).
 */
export function parseValue(
  kind: number,
  flags: number,
  enumTab: Record<string, number> | undefined,
  value: Literal,
  calcIndex?: (c: number[]) => number,
  animName?: (v: Literal) => number,
): StyleValue {
  if (kind === KIND["animName"]) {
    if (value === "none") return { mode: M_PX, v: 0 };
    if (animName === undefined) return bad(`expected "none" or keyframes`);
    return { mode: M_PX, v: animName(value) };
  }
  if (kind === K_ENUM && typeof value === "string") {
    const tab = enumTab!;
    const hit = tab[value.trim()];
    if (hit === undefined) return bad(`'${value}' (expected one of ${Object.keys(tab).map((k) => JSON.stringify(k)).join(", ")})`);
    return { mode: M_PX, v: hit };
  }
  const r = parseScalar(kind, flags, value, (c) => calcIndex!(c));
  return typeof r === "string" ? bad(r) : { mode: r[0], v: r[1] };
}

/** Easing to five { mode, v }: number and four parameters (the five property numbers of transitionTimingFunction / animationTimingFunction). */
export function easingValues(flags: number, value: Literal): StyleValue[] {
  const e = parseEasing(value, (flags & NOSPRING) === 0);
  return typeof e === "string" ? bad(e) : e.map((v): StyleValue => ({ mode: M_PX, v }));
}

/** Whole-group flex to { mode, v } of [grow, shrink, basis] (as Tailwind flex-1 / flex-auto / flex-initial / flex-none). */
export function flexValues(value: Literal): StyleValue[] {
  const r = parseFlex(value);
  return typeof r === "string" ? bad(r) : r.map(([mode, v]): StyleValue => ({ mode, v }));
}

/** Result of runtimeTable (arguments of styleTable in lapis/src/style.ts) */
export interface RuntimeTable {
  names: string;
  spec: number[];
  enumNames: string;
  enumCodes: number[];
}

/**
 * Run-time table (arguments of styleTable in lapis/src/style.ts): names (space separated), 10 numbers per name, enum names (space separated), enum values.
 * animNames: names accepted by animationName to values ("none" and theme keyframes; treated as its enum).
 */
export function runtimeTable(animNames: Map<string, number> = new Map([["none", 0]])): RuntimeTable {
  const names = [...NAMES.keys()];
  const spec: number[] = [];
  const enumNames: string[] = [];
  const enumCodes: number[] = [];
  for (const n of names) {
    const e = NAMES.get(n)!;
    let tab: Record<string, number> | undefined;
    if (e.kind === K_ENUM) tab = ENUMS[PROPS[e.props[0]!]![0]];
    else if (e.kind === KIND["animName"]) {
      const t: Record<string, number> = {};
      for (const [k, v] of animNames) t[k] = v;
      tab = t;
    }
    const start = enumNames.length;
    if (tab) for (const k of Object.keys(tab)) {
      enumNames.push(k);
      enumCodes.push(tab[k]!);
    }
    // five property numbers of easing: only the first goes into the table (the run time expands in the fixed order number + parameters, as K_EASING in style.ts)
    const ps = [...e.props, -1, -1, -1, -1].slice(0, 4);
    spec.push(e.level, e.kind, e.flags, start, enumNames.length - start, e.kind === KIND["easing"] ? 1 : e.props.length, ...ps);
  }
  return { names: names.join(" "), spec, enumNames: enumNames.join(" "), enumCodes };
}
