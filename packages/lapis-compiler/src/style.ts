import { calcTerms, semanticColors, radiusSlots, shadowSlots } from "@lapisui/core/compiler-contracts";
export { calcTerms };
import type { StyleLookup } from "./style-lookup.js";
export type { StyleLookup } from "./style-lookup.js";
// Shared parsing of the Tailwind subset: class literals to style records, precomputed for release and registered on demand in development.
// This is the only implementation (lapis-compiler, Typelith-subset TS: Node runs the tsc output, natively Typelith compiles it): lapis's transform (transform.ts) uses it at compile time.
//
//   const reg = new StyleRegistry();
//   reg.styleOf("flex gap-2 hover:bg-blue-600")   → StyleId (same literal, same number; an unknown class throws UiStyleError naming the class)
//   reg.table()                                    → array of numbers (argument of registerStyles; number 0 is the empty style)
//
// Each StyleId is a list of conditional records (req / forbid are state word bits, rank is the variant order), each of COND_FIELDS + FIELDS.length numbers,
// in the order decoded by crates/lapis/src/ui/style.rs. Conflicts: within a rank a later class overrides an earlier one (Tailwind orders by CSS order; here by writing
// order). The theme (theme.ts, lith.theme.ts) can extend the scales; class strings joined at run time use classTable / combine.


import { CURSOR, FIELDS, BIT, BIT2, BIT3, BIT4 } from './generated/style-fields.js';
export { FIELDS, BIT, BIT2, BIT3, BIT4 };

/** Properties of one record: each name in FIELDS to a number (mask, mode, value). A dictionary: read and written by name (setField). */
export type StyleProps = Record<string, number>;
/** A length: { mode (as UNIT), v, scale (0, REM, DPX) } */
interface Length {
  mode: number;
  v: number;
  scale: number;
}
/** A color (theme semantic colors carry a dark value): 0xRRGGBBAA */
export interface ColorPair {
  token?: number;
  light: number;
  dark?: number;
}
/** One family of the theme's fonts */
export interface FontFamilyEntry {
  /** fontFamily of the style record: sans 0, mono 1, others from 2 */
  id: number;
  /** glyphs missing from the main face fall back to monospace */
  mono: boolean;
  /** asset descriptions of the font files (describeAsset in assets.ts) */
  assets: readonly AssetDescriptor[];
}
// Numeric theme entries are px. Unit-bearing entries keep reference pixels across the JIT boundary.
export type ScaleValue = number | { px: number; unit: "rem" | "dpx" };
export type FontScaleValue = readonly [ScaleValue, number];

function scalePixels(value: ScaleValue): number {
  return typeof value === "number" ? value : value.px;
}
function scaleUnit(value: ScaleValue): number {
  return typeof value === "number" ? 0 : value.unit === "rem" ? REM : DPX;
}

/**
 * The theme Scales reads (Theme of theme.ts satisfies it structurally; all optional: tests and some callers give only part). containers also accepts a plain object (name to px).
 */
export interface ThemeInput {
  readonly springs?: ReadonlyMap<string, [number, number]>;
  readonly colors?: ReadonlyMap<string, ColorPair>;
  readonly spacing?: ReadonlyMap<string, ScaleValue>;
  readonly radius?: ReadonlyMap<string, ScaleValue>;
  readonly fontSize?: ReadonlyMap<string, FontScaleValue>;
  /** On the Web with a coarse pointer (theme.ts, `web-coarse`). */
  readonly coarseSpacing?: ReadonlyMap<string, ScaleValue>;
  readonly coarseFontSize?: ReadonlyMap<string, FontScaleValue>;
  readonly fontFamily?: ReadonlyMap<string, string>;
  readonly fonts?: ReadonlyMap<string, readonly AssetDescriptor[]>;
  readonly screens?: { readonly [name: string]: number | undefined };
  readonly containers?: Map<string, number> | Record<string, number>;
  readonly keyframes?: ReadonlyMap<string, Keyframes>;
  readonly animation?: ReadonlyMap<string, Animation>;
}
/** Table of coefficient groups (calcTerms) */
interface CalcTable {
  list: number[][];
  index: Map<string, number>;
}
/** Table of keyframes (results of normalizeKeyframes) */
interface KeyframesTable {
  list: Keyframes[];
  index: Map<string, number>;
}

/** grid-cols-N / grid-rows-N / col-span-N / row-span-N take N up to this (the inventory grid needs 16 columns). */
const MAX_GRID_TRACKS = 64;
const FIELD_BIT: Record<string, string> = {
  ex1: "ease", ey1: "ease", ex2: "ease", ey2: "ease", ax1: "aEase", ay1: "aEase", ax2: "aEase", ay2: "aEase", inXMode: "inX", inYMode: "inY",
  outXMode: "outX", outYMode: "outY",
  wMode: "w", w: "w", hMode: "h", h: "h", fontSize: "font", lineHeight: "font", minWMode: "minW", maxWMode: "maxW", minHMode: "minH",
  maxHMode: "maxH", basisMode: "basis", insetTMode: "insetT", insetRMode: "insetR", insetBMode: "insetB", insetLMode: "insetL",
  leadingMode: "leading", tx: "translate", ty: "translateY", verticalAlignLen: "verticalAlign",
  padTMode: "padT", padRMode: "padR", padBMode: "padB", padLMode: "padL", marTMode: "marT", marRMode: "marR", marBMode: "marB",
  marLMode: "marL", gapXMode: "gapX", gapYMode: "gapY",
};
/** Values of verticalAlign (8 = length, verticalAlignLen is px upward), values of textDecorationStyle, underline-offset-auto */
export const VERTICAL_ALIGN: string[] = ["baseline", "sub", "super", "top", "middle", "bottom", "text-top", "text-bottom"];
export const DECORATION_STYLE: string[] = ["solid", "double", "dotted", "dashed", "wavy"];
export const UNDERLINE_OFFSET_AUTO = -32768;
// fields that are not properties and are computed separately when merging
const UNIT_FIELDS = new Set(["mask", "mask2", "mask3", "mask4", "remM", "remM2", "dpxM", "dpxM2", "cornerScale"]);
// single-corner radius fields, in CSS border-radius order: top-left, top-right, bottom-right, bottom-left
export const CORNER_FIELDS: readonly string[] = ["radiusTL", "radiusTR", "radiusBR", "radiusBL"];
// rounded-<side or corner>-* (Tailwind v3) to the corners written (indexes into CORNER_FIELDS). Writing-direction s / e / ss / se / es / ee: native is left-to-right only, like text-start
const CORNER_SIDES: Record<string, number[]> = { t: [0, 1], r: [1, 2], b: [2, 3], l: [3, 0], tl: [0], tr: [1], br: [2], bl: [3], s: [0, 3], e: [1, 2], ss: [0], se: [1], ee: [2], es: [3] };

export const ALIGN: Record<string, number> = { stretch: 0, start: 1, center: 2, end: 3, baseline: 4 };
export const JUSTIFY: Record<string, number> = { start: 0, center: 1, end: 2, between: 3, around: 4, evenly: 5 };
// Length units (modes in the record, as U_* in crates/lapis/src/ui/style.rs): auto 0, px 1, percent 2 (the value is a ratio: w-full = 1, w-1/2 = 0.5),
// fit-content 3, vw 4 / vh 5 (ratio of the viewport: w-screen = 1), min-content 6, max-content 7, calc 8 (value is an index into the calc table, calcTable).
// rem and dpx are not modes: values are stored in px (rem at 16 px/rem as reference pixels) and the field's bit in remM / dpxM of the record marks them; merging styles multiplies by the font scale /
// divides by the screen scale (UiStyle.units in uistyle.ts)
export const UNIT = { auto: 0, px: 1, pct: 2, fit: 3, vw: 4, vh: 5, min: 6, max: 7, calc: 8 };
// sizes (w / h): as UNIT (fixed = px)
export const SIZE = { auto: 0, fixed: 1, pct: 2, fit: 3, vw: 4, vh: 5, min: 6, max: 7, calc: 8 };
// lengths of min / max / basis / inset: 0 unset (min: automatic minimum size; max: no limit; basis, inset: auto), 1 px, 2 percent (ratio), 4 vw, 5 vh, 8 calc
export const LEN = { auto: 0, px: 1, pct: 2, vw: 4, vh: 5, calc: 8 };
// modes of margin, padding and gap: 0 px (default), 2 percent (margin and padding by the containing block's width, gap by its own content box width / height), 4 vw, 5 vh, 8 calc
// 9 auto: margins only (m*-auto; MAR_AUTO in crates/lapis), length 0; shares the free space in flex and centers a positioned element between both insets
export const PAD_MODE = { px: 0, pct: 2, vw: 4, vh: 5, calc: 8, auto: 9, safe: 10, keyboard: 11 };
// length scale (bits in remM / dpxM of the record): 0 none, 1 rem, 2 dpx
const REM = 1;
const DPX = 2;
// number of calc coefficients: px, percent (ratio), vw (ratio), vh (ratio), rem (reference pixels, 16 px/rem)
export const CALC_TERMS = 5;
// display: 0 block, 1 flex, 2 none (hidden), 3 grid; position: 0 static, 1 relative, 2 absolute; self: 0 auto, else ALIGN + 1
export const DISPLAY = { block: 0, flex: 1, none: 2, grid: 3 };

// cursor-*: the cursor field value is an index into this table (0 auto); the host sets the window's mouse cursor from it
export { CURSOR };
export const POSITION = { static: 0, relative: 1, absolute: 2, sticky: 3, fixed: 4 };
// align-content (lines of flex-wrap): 0 normal (= stretch), 1 start, 2 center, 3 end, 4 between, 5 around, 6 evenly, 7 stretch
export const CONTENT: Record<string, number> = { normal: 0, start: 1, center: 2, end: 3, between: 4, around: 5, evenly: 6, stretch: 7 };
// leading: 0 unset, 1 px, 2 multiple of the font size
export const LEADING_MODE = { none: 0, px: 1, factor: 2 };
export const OVERSCROLL: Record<string, number> = { auto: 0, contain: 1, none: 2 };
export const OVERFLOW = { visible: 0, auto: 1, hidden: 2 };
// text-align (native has no writing direction; start / end follow LTR)
export const TEXT_ALIGN = { left: 0, center: 1, right: 2 };
// white-space, overflow-wrap, word-break
export const WHITESPACE: Record<string, number> = { normal: 0, nowrap: 1, pre: 2, "pre-wrap": 3, "pre-line": 4 };
export const OVERFLOW_WRAP = { normal: 0, "break-word": 1, anywhere: 2 };
export const WORD_BREAK = { normal: 0, "break-all": 1, "keep-all": 2 };
/** text-decoration-line (none cannot remove a decoration propagated from an ancestor, as in CSS) */
export const TEXT_DECORATION: Record<string, number> = { none: 0, underline: 1, "line-through": 2, overline: 3 };
/** font-variant-numeric (the native font key and macOS OpenType features use this order: tnum pnum lnum onum zero) */
export const FONT_VARIANT_NUMERIC: Record<string, number> = { normal: 0, "tabular-nums": 1, "proportional-nums": 2, "lining-nums": 3, "oldstyle-nums": 4, "slashed-zero": 5 };
/** tracking-* (letter-spacing, em) */
export const TRACKING: Record<string, number> = { tighter: -0.05, tight: -0.025, normal: 0, wide: 0.025, wider: 0.05, widest: 0.1 };
// object-fit (<img>): 0 fill (CSS default), 1 contain, 2 cover, 3 none, 4 scale-down
export const OBJECT_FIT: Record<string, number> = { fill: 0, contain: 1, cover: 2, none: 3, "scale-down": 4 };
const LEADING: Record<string, number> = { none: 1, tight: 1.25, snug: 1.375, normal: 1.5, relaxed: 1.625, loose: 2 };
// max-w-xs … 7xl (Tailwind v3, rem: values are reference pixels at 16 px/rem, with the rem bit)
export const MAX_W: Record<string, number> = { xs: 320, sm: 384, md: 448, lg: 512, xl: 576, "2xl": 672, "3xl": 768, "4xl": 896, "5xl": 1024, "6xl": 1152, "7xl": 1280 };
// shadow-* (the shadow field of the record; emit_paint in crates/lapis/src/ui/scene.rs takes shadow parameters from it): 3 is the custom shadow of inline style
// (SHADOW_CUSTOM in style-fields.json), not for classes. Native paints one shadow layer: for Tailwind's two layers (md, lg, xl) the first (main) one is used
export const SHADOW = { none: 0, xs: 7, sm: 1, md: 2, lg: 4, xl: 5, "2xl": 6 };
// animate-* (Tailwind v3 default keyframes, compiled by scene generation into compositor loop animations): 0 none (animate-none)
export const ANIMATION: Record<string, number> = { none: 0, spin: 1, ping: 2, pulse: 3, bounce: 4 };
// animate-in / animate-out of tw-animate-css and keyframe animations (theme animate-<name>, animationName in style): value is KF_BASE + index into the keyframe table
export const ANIM_ENTER = 5;
export const ANIM_EXIT = 6;
export const KF_BASE = 16;
export const MAX_KEYFRAMES = 255 - KF_BASE;
// easing (motion.ts): 0-3 linear, in, out, in-out, 4 CSS ease, 5 custom cubic-bezier, 6 spring
export const EASE: Record<string, number> = { linear: 0, in: 1, out: 2, "in-out": 3 };
// transition bits: 1 colors (background, text, border), 2 opacity, 4 shadow, 8 position (layout x, y), 16 size
export const TRANSITION: Record<string, number> = { "": 1 | 2 | 4 | 8, all: 31, colors: 1, opacity: 2, shadow: 4, transform: 8, none: 0 };

// spacing scale (Tailwind v3 default): key to reference pixels (n × 4; Tailwind's scale is rem, so all but px and 0 carry the rem bit)
const SPACING = new Map<string, number>([["0", 0], ["px", 1]]);
const REM_SPACING = new Set<string>();
for (const k of [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96]) {
  SPACING.set(String(k), k * 4);
  REM_SPACING.add(String(k));
}

// font sizes: [size, line height] (Tailwind v3 fontSize scale, rem as reference pixels at 16 px/rem: with the rem bit, size and line height in the same bit group, scaling together with the font scale).
// text-5xl … 9xl have a unitless line height 1 in Tailwind; stored here as px equal to the size (text-* always writes both, so the result is the same)
const FONT_SIZE: Record<string, [number, number]> = {
  xs: [12, 16], sm: [14, 20], base: [16, 24], lg: [18, 28], xl: [20, 28], "2xl": [24, 32], "3xl": [30, 36], "4xl": [36, 40],
  "5xl": [48, 48], "6xl": [60, 60], "7xl": [72, 72], "8xl": [96, 96], "9xl": [128, 128],
};
const FONT_WEIGHT: Record<string, number> = { thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
// font stacks (Tailwind v4 defaults): the Web emits the whole stack, the theme's fontFamily adds / overrides; native picks an embedded font by the generic family in the stack (fontFamilyField)
const FONT_FAMILY: Record<string, string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
};
/** record value of font-family: 0 sans (lith-sans / system UI font), 1 mono (lith-mono / system monospace); other theme font names from 2 */
export const FONT_FAMILY_FIELD = { sans: 0, mono: 1 };
/** @font-face family name on the Web for a theme fonts family */
export const webFontFamily = (name: string): string => `lith-font-${name}`;
const GENERIC_FAMILY: Record<string, number> = { "ui-monospace": 1, monospace: 1, "ui-serif": -1, serif: -1, "ui-sans-serif": 0, "sans-serif": 0, "system-ui": 0 };
/** Embedded font a font stack uses natively: the first generic family in the stack (monospace → 1, sans-serif / system-ui → 0), sans without one;
 *  serif has no embedded font and returns undefined (Web only) */
export function fontFamilyField(stack: string): number | undefined {
  for (const name of stack.split(",")) {
    const g = GENERIC_FAMILY[name.trim().replace(/^["']|["']$/g, "").toLowerCase()];
    if (g !== undefined) return g < 0 ? undefined : g;
  }
  return FONT_FAMILY_FIELD.sans;
}
const RADIUS: Record<string, number> = { none: 0, xs: 1, sm: 2, "": 4, md: 6, lg: 8, xl: 12, "2xl": 16, "3xl": 24, full: 9999 };
// radius keys that are in rem (full is 9999px)
const REM_RADIUS = ["xs", "sm", "", "md", "lg", "xl", "2xl", "3xl"];
const BORDER_WIDTH: Record<string, number> = { "": 1, 0: 0, 2: 2, 4: 4, 8: 8 };
const OPACITY = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100];
// duration-* / delay-*: as Tailwind v4, any integer (ms) and [Nms] / [Ns]

// palette (all 22 default color families of Tailwind v3.4, levels 50 … 950, from lib/public/colors.js of tailwindcss@3.4.17, MIT: licenses/tailwindcss.txt): 0xRRGGBBAA
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const PALETTE_HEX: Record<string, string[]> = {
  slate: ["f8fafc", "f1f5f9", "e2e8f0", "cbd5e1", "94a3b8", "64748b", "475569", "334155", "1e293b", "0f172a", "020617"],
  gray: ["f9fafb", "f3f4f6", "e5e7eb", "d1d5db", "9ca3af", "6b7280", "4b5563", "374151", "1f2937", "111827", "030712"],
  zinc: ["fafafa", "f4f4f5", "e4e4e7", "d4d4d8", "a1a1aa", "71717a", "52525b", "3f3f46", "27272a", "18181b", "09090b"],
  neutral: ["fafafa", "f5f5f5", "e5e5e5", "d4d4d4", "a3a3a3", "737373", "525252", "404040", "262626", "171717", "0a0a0a"],
  stone: ["fafaf9", "f5f5f4", "e7e5e4", "d6d3d1", "a8a29e", "78716c", "57534e", "44403c", "292524", "1c1917", "0c0a09"],
  red: ["fef2f2", "fee2e2", "fecaca", "fca5a5", "f87171", "ef4444", "dc2626", "b91c1c", "991b1b", "7f1d1d", "450a0a"],
  orange: ["fff7ed", "ffedd5", "fed7aa", "fdba74", "fb923c", "f97316", "ea580c", "c2410c", "9a3412", "7c2d12", "431407"],
  amber: ["fffbeb", "fef3c7", "fde68a", "fcd34d", "fbbf24", "f59e0b", "d97706", "b45309", "92400e", "78350f", "451a03"],
  yellow: ["fefce8", "fef9c3", "fef08a", "fde047", "facc15", "eab308", "ca8a04", "a16207", "854d0e", "713f12", "422006"],
  lime: ["f7fee7", "ecfccb", "d9f99d", "bef264", "a3e635", "84cc16", "65a30d", "4d7c0f", "3f6212", "365314", "1a2e05"],
  green: ["f0fdf4", "dcfce7", "bbf7d0", "86efac", "4ade80", "22c55e", "16a34a", "15803d", "166534", "14532d", "052e16"],
  emerald: ["ecfdf5", "d1fae5", "a7f3d0", "6ee7b7", "34d399", "10b981", "059669", "047857", "065f46", "064e3b", "022c22"],
  teal: ["f0fdfa", "ccfbf1", "99f6e4", "5eead4", "2dd4bf", "14b8a6", "0d9488", "0f766e", "115e59", "134e4a", "042f2e"],
  cyan: ["ecfeff", "cffafe", "a5f3fc", "67e8f9", "22d3ee", "06b6d4", "0891b2", "0e7490", "155e75", "164e63", "083344"],
  sky: ["f0f9ff", "e0f2fe", "bae6fd", "7dd3fc", "38bdf8", "0ea5e9", "0284c7", "0369a1", "075985", "0c4a6e", "082f49"],
  blue: ["eff6ff", "dbeafe", "bfdbfe", "93c5fd", "60a5fa", "3b82f6", "2563eb", "1d4ed8", "1e40af", "1e3a8a", "172554"],
  indigo: ["eef2ff", "e0e7ff", "c7d2fe", "a5b4fc", "818cf8", "6366f1", "4f46e5", "4338ca", "3730a3", "312e81", "1e1b4b"],
  violet: ["f5f3ff", "ede9fe", "ddd6fe", "c4b5fd", "a78bfa", "8b5cf6", "7c3aed", "6d28d9", "5b21b6", "4c1d95", "2e1065"],
  purple: ["faf5ff", "f3e8ff", "e9d5ff", "d8b4fe", "c084fc", "a855f7", "9333ea", "7e22ce", "6b21a8", "581c87", "3b0764"],
  fuchsia: ["fdf4ff", "fae8ff", "f5d0fe", "f0abfc", "e879f9", "d946ef", "c026d3", "a21caf", "86198f", "701a75", "4a044e"],
  pink: ["fdf2f8", "fce7f3", "fbcfe8", "f9a8d4", "f472b6", "ec4899", "db2777", "be185d", "9d174d", "831843", "500724"],
  rose: ["fff1f2", "ffe4e6", "fecdd3", "fda4af", "fb7185", "f43f5e", "e11d48", "be123c", "9f1239", "881337", "4c0519"],
};
export const COLORS = new Map<string, number>([["transparent", 0], ["black", 0x000000ff], ["white", 0xffffffff]]);
for (const name of Object.keys(PALETTE_HEX)) {
  PALETTE_HEX[name]!.forEach((hex, i) => {
    COLORS.set(`${name}-${SHADES[i]!}`, parseInt(hex + "ff", 16));
  });
}
// default ring width (3 px)
const RING_WIDTH: Record<string, number> = { "": 3, 0: 0, 1: 1, 2: 2, 4: 4, 8: 8 };

import { MotionError, parseTime, parseEasing, serializeKeyframes, EASE_CSS, DIRECTION, FILL } from "./motion.js";
import type { Keyframes, Animation } from "./motion.js";
import type { AssetDescriptor } from "./asset-types.js";

export const SCREEN_NAMES: string[] = ["sm", "md", "lg", "xl", "2xl"];
const SCREENS = [640, 768, 1024, 1280, 1536];
export const CONTAINER_NAMES: string[] = ["3xs", "2xs", "xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"];
const CONTAINERS = [256, 288, 320, 384, 448, 512, 576, 672, 768, 896, 1024, 1152, 1280];

// The scales of one program: defaults plus the theme's (theme.ts); read through SC while parsing a class (synchronous, set by Scales.use before parsing)
/** dictionary to Map (same order) */
function mapOf<T>(d: Record<string, T>): Map<string, T> {
  const m = new Map<string, T>();
  for (const k of Object.keys(d)) m.set(k, d[k]!);
  return m;
}

export class Scales {
  spacing: Map<string, number> = new Map(SPACING);
  springs = new Map<string, [number, number]>();
  colors: Map<string, ColorPair> = new Map([...COLORS].map(([k, v]): [string, ColorPair] => [k, { light: v }]));
  radius: Map<string, number> = mapOf(RADIUS);
  fontSize: Map<string, readonly [number, number]> = mapOf<readonly [number, number]>(FONT_SIZE);
  screens: number[] = [...SCREENS];
  containers: Map<string, number> = new Map(CONTAINER_NAMES.map((name, i): [string, number] => [name, CONTAINERS[i]!]));
  spacingUnits = new Map<string, number>([...REM_SPACING].map(k => [k, REM]));
  radiusUnits = new Map<string, number>(REM_RADIUS.map(k => [k, REM]));
  fontSizeUnits = new Map<string, number>(Object.keys(FONT_SIZE).map(k => [k, REM]));
  coarseSpacing: ReadonlyMap<string, ScaleValue> = new Map();
  coarseFontSize: ReadonlyMap<string, FontScaleValue> = new Map();
  fontFamily: Map<string, string> = mapOf(FONT_FAMILY);
  /** theme fonts: name to { id (fontFamily of the record: sans 0, mono 1, others from 2), mono (missing glyphs fall back to monospace), assets } */
  fonts: Map<string, FontFamilyEntry> = new Map();
  // theme keyframes (name to result of normalizeKeyframes in motion.ts) and animations (name to result of parseAnimationShorthand)
  keyframes: Map<string, Keyframes> = new Map();
  animation: Map<string, Animation> = new Map();
  constructor(theme?: ThemeInput) {
    addSemanticColors(this.colors);
    if (!theme) return;
    if (theme.coarseSpacing) this.coarseSpacing = theme.coarseSpacing;
    if (theme.coarseFontSize) this.coarseFontSize = theme.coarseFontSize;
    for (const [name, spring] of theme.springs ?? []) this.springs.set(name, spring);
    // containers: the theme's Map or a plain object (name to px)
    const cs = theme.containers;
    if (cs instanceof Map) {
      for (const [name, size] of cs) this.addContainer(name, size);
    } else if (typeof cs === "object" && cs !== null) {
      const dict = cs as Record<string, number>;
      for (const name of Object.keys(dict)) this.addContainer(name, dict[name]!);
    }
    if (theme.keyframes) for (const [k, v] of theme.keyframes) this.keyframes.set(k, v);
    if (theme.animation) for (const [k, v] of theme.animation) this.animation.set(k, v);
    for (const [k, v] of theme.spacing ?? []) {
      this.spacing.set(k, scalePixels(v));
      this.spacingUnits.set(k, scaleUnit(v));
    }
    for (const [k, v] of theme.colors ?? []) this.colors.set(k, v);
    if (theme.colors?.has("ring") && !theme.colors.has("focusRing")) this.colors.set("focusRing", theme.colors.get("ring")!);
    for (const [k, v] of theme.fontFamily ?? []) this.fontFamily.set(k, v);
    // bundled fonts: the Web font stack gets the @font-face family name (webFontFamily) in front and the original stack (a same-named fontFamily or the default sans
    // stack) as fallback; the native fontFamily field is the family number
    let next = 2;
    for (const [name, assets] of theme.fonts ?? []) {
      const base = this.fontFamily.get(name) ?? FONT_FAMILY.sans;
      const id = name === "sans" ? FONT_FAMILY_FIELD.sans : name === "mono" ? FONT_FAMILY_FIELD.mono : next++;
      this.fonts.set(name, { id, mono: name === "mono" || fontFamilyField(base!) === FONT_FAMILY_FIELD.mono, assets });
      this.fontFamily.set(name, `${JSON.stringify(webFontFamily(name))}, ${base}`);
    }
    for (const [k, v] of theme.radius ?? []) {
      this.radius.set(k, scalePixels(v));
      this.radiusUnits.set(k, scaleUnit(v));
    }
    for (const [k, v] of theme.fontSize ?? []) {
      this.fontSize.set(k, [scalePixels(v[0]), v[1]]);
      this.fontSizeUnits.set(k, scaleUnit(v[0]));
    }
    SCREEN_NAMES.forEach((n, i) => {
      const v = theme.screens?.[n];
      if (v !== undefined) this.screens[i] = v;
    });
  }
  private addContainer(name: string, size: number): void {
    if (!Number.isFinite(size) || size < 0) throw new Error(`invalid container size: ${name}`);
    this.containers.set(name, size);
  }
}
let SC = new Scales();
// table that registers calc while parsing a class (of the StyleRegistry, set in token)
let CALC: CalcTable | null = null;
// registers keyframes while parsing a class (StyleRegistry, set in token; theme animate-<name>)
let KF: ((kf: Keyframes) => number) | null = null;

export class UiStyleError extends Error {
  className: string;
  constructor(className: string, literal: string, reason?: string) {
    super(`unknown or unsupported Tailwind class '${className}'${reason ? ` (${reason})` : ""} in class literal "${literal}"`);
    this.name = "UiStyleError";
    this.className = className;
  }
}

/** A class whose length is a name of the theme's spacing: the name is its first group (css.ts writes these as variables). */
export const spacingClass = /^-?(?:p[xytrbl]?|m[xytrbl]?|gap(?:-[xy])?|w|h|size|min-w|max-w|min-h|max-h|basis|top|right|bottom|left|inset(?:-[xy])?|translate-[xy])-(.+)$/;

/** Why a class that reads like a name of the theme is unknown, and what to write (undefined: it reads like no such class). */
function missingScale(util: string): string | undefined {
  const spacing = util === "touch-target" ? "hit-min" : spacingClass.exec(util)?.[1], radius = /^rounded(?:-(?:tl|tr|br|bl|[trbl]))?-(.+)$/.exec(util)?.[1];
  const text = /^text-(.+)$/.exec(util)?.[1], name = spacing ?? radius ?? text;
  if (name === undefined || !/^[a-z][a-z0-9-]*$/.test(name)) return undefined;
  return `the theme has no ${spacing !== undefined ? "spacing" : radius !== undefined ? "radius" : "font size or color"} '${name}': add it to lith.theme.ts or, for the components of @lapisui/kit, write extends: ["@lapisui/kit/theme"] there`;
}

/** An empty property set: every field 0, nothing set. */
export function emptyProps(): StyleProps {
  const p: StyleProps = {};
  for (const f of FIELDS) p[f] = 0;
  return p;
}

/** Copy of properties (same keys, same order) */
function copyProps(p: StyleProps): StyleProps {
  const q: StyleProps = {};
  for (const k of Object.keys(p)) q[k] = p[k]!;
  return q;
}

function setField(p: StyleProps, field: string, v: number): void {
  p[field] = v;
  const g = FIELD_BIT[field] ?? field;
  const b2 = BIT2[g];
  const b3 = BIT3[g];
  const b4 = BIT4[g];
  if (b2 !== undefined) p["mask2"] = (p["mask2"]! | (1 << b2)) >>> 0;
  else if (b3 !== undefined) p["mask3"] = (p["mask3"]! | (1 << b3)) >>> 0;
  else if (b4 !== undefined) p["mask4"] = (p["mask4"]! | (1 << b4)) >>> 0;
  else p["mask"] = (p["mask"]! | (1 << BIT[g]!)) >>> 0;
}

// Declarations meaningful on the Web only (text-align, cursor …): not record fields, not in native serialization or masks; they take part in merging (later wins), conflict detection and Web atoms.
// Native / Node hosts report an error on class literals with them (the transform registers requires("web"), see StyleRegistry.webOnly).
// Web declarations are not in the property dictionary (which only holds numbers): kept by property object (read with webOf)
const WEB = new WeakMap<StyleProps, Record<string, string>>();
/** Web-only declarations of a record (CSS property to value), undefined without any. */
export function webOf(p: StyleProps): Record<string, string> | undefined {
  return WEB.get(p);
}
function setWeb(p: StyleProps, property: string, value: string): void {
  let web = WEB.get(p);
  if (web === undefined) {
    web = {};
    WEB.set(p, web);
  }
  web[property] = value;
}
/** A Web-only declaration that also takes the conflict bit of a native field (owner listed in WEB_OWNER): the native field is written as 0 / mode 0 and the Web declaration overrides it */
function setWebOver(p: StyleProps, property: string, value: string, field: string, modeField?: string): void {
  setField(p, field, 0);
  if (modeField) setField(p, modeField, 0);
  setWeb(p, property, value);
}
/** Web-only declarations the native renderer cannot draw yet: the explanation in the error (property to reason) */
const WEB_ONLY: Record<string, string> = { "text-align": "the native text layout has no justification (text-left, text-center and text-right work everywhere)",
  display: "the native layout has no inline formatting (only block, flex, grid and none)",
  "@sr-only": "visually-hidden content is expressed with accessibility props on native",
  "resize": "the native renderer has no resize handles",
  "touch-action": "the native renderer has no touch-action",
  "font-family": "the native renderer has no serif font (sans and mono font stacks work everywhere)",
  "white-space": "the native text layout has no break-spaces (normal, nowrap, pre, pre-wrap and pre-line work everywhere)" };
/** A Web-only declaration sharing its CSS property with a native field: property to the conflict bit it takes (that class sets it too, the value only serves conflict detection; the Web declaration comes later and wins) */
const WEB_OWNER: Record<string, string> = { "text-align": "textAlign", display: "display", "white-space": "whitespace",
  "font-family": "fontFamily" };
/** A Web declaration that also has a native counterpart (the font-family stack is carried by the fontFamily field) is not Web-only */
const nativeBacked = (property: string, value: string): boolean =>
  property === "font-family" && (fontFamilyField(value) !== undefined || value.startsWith('"lith-font-'));
/** Web declarations of a record with no native counterpart */
const webOnlyProperties = (p: StyleProps): string[] => {
  const web = WEB.get(p) ?? {};
  return Object.keys(web).filter((k) => !nativeBacked(k, web[k]!));
};

// a field value scales with the font scale (rem) / is in device pixels (dpx): the bit of its group in remM(2) / dpxM(2) of the record
function setScale(p: StyleProps, field: string, scale: number): void {
  if (scale === 0) return;
  // single-corner radius is in mask4: its rem / dpx bits live in cornerScale (0-3 rem, 4-7 dpx, corners top-left, top-right, bottom-right, bottom-left)
  const corner = CORNER_FIELDS.indexOf(field);
  if (corner >= 0) { p["cornerScale"] = (p["cornerScale"]! | ((scale === REM ? 1 : 16) << corner)) & 0xff; return; }
  const g = FIELD_BIT[field] ?? field;
  const hi = BIT2[g] !== undefined;
  const k = (scale === REM ? "remM" : "dpxM") + (hi ? "2" : "");
  p[k] = (p[k]! | (1 << (hi ? BIT2[g]! : BIT[g]!))) >>> 0;
}

// a length: { mode (as UNIT), v, scale (0, REM, DPX) }
const pxLen = (v: number, scale = 0): Length => ({ mode: UNIT.px, v, scale });

// arbitrary value [N<unit>]: px, rem (reference pixels at 16 px/rem, with the rem bit), dpx (device pixels, with the dpx bit); with rel also %, vw / vh (dvw svw lvw as vw,
// dvh svh lvh as vh: a desktop window has no collapsing address bar, the three are the same) and calc(…)
function arbitrary(key: string, rel: boolean): Length | undefined {
  let m = /^\[(\d+(?:\.\d+)?)(px|rem|dpx|%|vw|vh|dvw|svw|lvw|dvh|svh|lvh)\]$/.exec(key);
  if (m) {
    const n = Number(m[1]);
    const u = m[2];
    if (u === "px") return pxLen(n);
    if (u === "rem") return pxLen(n * 16, REM);
    if (u === "dpx") return pxLen(n, DPX);
    if (!rel) return undefined;
    if (u === "%") return { mode: UNIT.pct, v: n / 100, scale: 0 };
    return { mode: u!.endsWith("w") ? UNIT.vw : UNIT.vh, v: n / 100, scale: 0 };
  }
  m = /^\[calc\((.+)\)\]$/.exec(key);
  return m && rel ? calcOf(m[1]!) : undefined;
}

// calc(…): linear combinations only (terms added / subtracted: number + unit px, %, vw, vh, rem; dvh etc. as above; unitless only 0; _ is a space in Tailwind syntax).
// With a single unit it becomes a length of that unit; else it is registered in the calc table and the length has mode calc with the index as value
function calcOf(src: string): Length | undefined {
  const c = calcTerms(src);
  if (c === undefined) return undefined;
  const used = c.map((x, k) => (x !== 0 ? k : -1)).filter((k) => k >= 0);
  if (used.length === 0) return pxLen(0);
  if (used.length === 1) {
    const k = used[0]!;
    if (c[k]! < 0) return undefined;
    if (k === 0) return pxLen(c[0]!);
    if (k === 4) return pxLen(c[4]!, REM);
    return { mode: k === 1 ? UNIT.pct : k === 2 ? UNIT.vw : UNIT.vh, v: c[k]!, scale: 0 };
  }
  if (CALC === null) return undefined;
  return { mode: UNIT.calc, v: calcIndexIn(CALC, c), scale: 0 };
}

// index in the calc table (same coefficients, same index)
function calcIndexIn(calcs: CalcTable, c: number[]): number {
  const key = c.join(",");
  let idx = calcs.index.get(key);
  if (idx === undefined) {
    idx = calcs.list.length;
    calcs.list.push(c);
    calcs.index.set(key, idx);
  }
  return idx;
}

// length: a spacing scale key (the default scale is rem) or an arbitrary [12px] / [1.5rem] / [1dpx]; with rel also arbitrary percent, vw, vh, calc
function len(key: string, rel = false): Length | undefined {
  if (SC.spacing.has(key)) return pxLen(SC.spacing.get(key)!, SC.spacingUnits.get(key) ?? 0);
  // Tailwind v4: any number off the scale (decimals too) is n × the 4 px base (rem, like scale keys); theme and default scale keys were matched above
  if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(key)) return pxLen(Number(key) * 4, REM);
  return arbitrary(key, rel);
}

// length or percentage: full = 100%, fractions 1/2 … 11/12, arbitrary [37.5%] / [50vw] / [calc(…)]
function lengthOrPct(key: string): Length | undefined {
  const l = len(key, true);
  if (l !== undefined) return l;
  if (key === "full") return { mode: UNIT.pct, v: 1, scale: 0 };
  const m = /^(\d+)\/(\d+)$/.exec(key);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    return b >= 2 && b <= 12 && a >= 1 && a < b ? { mode: UNIT.pct, v: a / b, scale: 0 } : undefined;
  }
  return undefined;
}

// writes a length: value, mode (only px when modeField is empty), scale bit; with padMode px is mode 0 (margin, padding, gap)
function setLen(p: StyleProps, field: string, modeField: string, l: Length, padMode = false): void {
  if (modeField) setField(p, modeField, padMode && l.mode === UNIT.px ? 0 : l.mode);
  setField(p, field, l.v);
  setScale(p, field, l.scale);
}

// px value from a scale table (undefined if absent)
const pxOf = (v: number | undefined): Length | undefined => (v === undefined ? undefined : pxLen(v));

// w-screen / h-screen / min-h-screen / h-dvh / h-svh / h-lvh / w-dvw …: 100% of the viewport (axis is w or h; d / s / l are the same in a desktop window)
function viewportKey(axis: string, key: string): Length | undefined {
  if (key === "screen") return { mode: axis === "h" ? UNIT.vh : UNIT.vw, v: 1, scale: 0 };
  if (axis === "h" && (key === "dvh" || key === "svh" || key === "lvh")) return { mode: UNIT.vh, v: 1, scale: 0 };
  if (axis === "w" && (key === "dvw" || key === "svw" || key === "lvw")) return { mode: UNIT.vw, v: 1, scale: 0 };
  return undefined;
}

const SIDES: Record<string, string[]> = { "": ["T", "R", "B", "L"], x: ["L", "R"], y: ["T", "B"], t: ["T"], r: ["R"], b: ["B"], l: ["L"] };
const INSET_SIDES: Record<string, string[]> = { inset: ["T", "R", "B", "L"], "inset-x": ["L", "R"], "inset-y": ["T", "B"], top: ["T"], right: ["R"], bottom: ["B"], left: ["L"] };
const BORDER_SIDES: Record<string, string[]> = { t: ["T"], r: ["R"], b: ["B"], l: ["L"], x: ["L", "R"], y: ["T", "B"] };

// flex: grow shrink basis (basis only auto and 0%)
function flexShorthand(p: StyleProps, grow: number, shrink: number, basisMode: number): void {
  setField(p, "grow", grow);
  setField(p, "shrink", shrink);
  setField(p, "basisMode", basisMode);
  setField(p, "basis", 0);
}

/** The two special values of style fields fill / stroke (PAINT_NONE / PAINT_CURRENT in crates/lapis/src/ui/path.rs): 0 = none, 1 = currentColor */
export const PAINT_NONE = 0;
export const PAINT_CURRENT = 1;

// color: a palette / theme name, optionally with an opacity modifier (bg-blue-500/50: alpha times 50%; /[0.35] too)
function colorOf(key: string): ColorPair | undefined {
  const m = /^(.+?)\/(\d+|\[(?:0?\.\d+|1(?:\.0+)?)\])$/.exec(key);
  const name = m ? m[1]! : key;
  const c = SC.colors.get(name) ?? arbitraryColor(name);
  if (!c) return undefined;
  const slot = colorSlots.indexOf(name);
  if (!m) return slot < 0 ? c : { light: c.light, token: slot * 256 + 255 };
  const pct = m[2]!.startsWith("[") ? Number(m[2]!.slice(1, -1)) : Number(m[2]) / 100;
  if (!(pct >= 0 && pct <= 1)) return undefined;
  if (slot >= 0) {
    const alpha = Math.round(pct * 255);
    return { light: ((c.light & ~255) + Math.round((c.light & 255) * alpha / 255)) >>> 0, token: slot * 256 + alpha };
  }
  const f = (v: number): number => (v - (v & 255) + Math.round((v & 255) * pct)) >>> 0;
  return c.dark === undefined ? { light: f(c.light) } : { light: f(c.light), dark: f(c.dark) };
}

// arbitrary color [#rgb] / [#rgba] / [#rrggbb] / [#rrggbbaa] (bg-[#123456])
function arbitraryColor(key: string): ColorPair | undefined {
  const m = /^\[#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\]$/.exec(key);
  if (!m) return undefined;
  let hex = m[1];
  if (hex!.length <= 4) hex = hex!.split("").map((c) => c + c).join("");
  if (hex!.length === 6) hex += "ff";
  return { light: parseInt(hex!, 16) >>> 0 };
}

// result of one utility class: p holds its properties; with a theme semantic color (with a dark value), dark is the extra record for dark mode (only those color fields)

/** Side result of one utility class: the dark record of semantic colors */
const colorSlots = Object.keys(semanticColors);
// Wire field order shared with ui/style/tokens.rs. Low bytes are slot and alpha.
const tokenFields = ["bg","color","borderColor","outlineColor","ringColor","ringOffsetColor","caretColor","textDecorationColor","fill","stroke","radius",...CORNER_FIELDS,"shadow"];
class TokenOut {
  refs: number[] = [];
  dark: StyleProps | undefined = undefined;
}

function setColor(p: StyleProps, field: string, c: ColorPair, out: TokenOut): void {
  setField(p, field, c.light);
  if (c.token !== undefined) out.refs.push(tokenFields.indexOf(field) * 65536 + c.token);
  if (c.dark !== undefined) {
    out.dark ??= emptyProps();
    setField(out.dark, field, c.dark);
  }
}

// writes one utility class (without variant prefixes) into p; returns false if unrecognized
function applyClass(p: StyleProps, cls: string, out: TokenOut): boolean {
  let m: RegExpExecArray | null;
  switch (cls) {
    case "flex": setField(p, "display", 1); return true;
    case "block": setField(p, "display", 0); return true;
    case "flex-row": setField(p, "dir", 0); return true;
    case "flex-col": setField(p, "dir", 1); return true;
    case "grow": case "flex-grow": setField(p, "grow", 1); return true;
    case "grow-0": case "flex-grow-0": setField(p, "grow", 0); return true;
    // shrink: default 1 (CSS initial flex-shrink), shrink-0 does not shrink
    case "shrink": case "flex-shrink": setField(p, "shrink", 1); return true;
    case "shrink-0": case "flex-shrink-0": setField(p, "shrink", 0); return true;
    // flex: 1 1 0% / 1 1 auto / 0 1 auto / none (as Tailwind; a 0% basis sizes by content when the parent's main size is indefinite, as in CSS)
    case "flex-1": flexShorthand(p, 1, 1, LEN.pct); return true;
    case "flex-auto": flexShorthand(p, 1, 1, LEN.auto); return true;
    case "flex-initial": flexShorthand(p, 0, 1, LEN.auto); return true;
    case "flex-none": flexShorthand(p, 0, 0, LEN.auto); return true;
    case "hidden": setField(p, "display", DISPLAY.none); return true;
    case "flex-wrap": setField(p, "wrap", 1); return true;
    case "flex-nowrap": setField(p, "wrap", 0); return true;
    case "static": setField(p, "position", POSITION.static); return true;
    case "relative": setField(p, "position", POSITION.relative); return true;
    case "absolute": setField(p, "position", POSITION.absolute); return true;
    case "sticky": setField(p, "position", POSITION.sticky); return true;
    case "fixed": setField(p, "position", POSITION.fixed); return true;
    case "@container": setField(p, "containerType", 1); return true;
    case "@container-normal": setField(p, "containerType", 0); return true;
    case "field-sizing-content": setField(p, "fieldSizing", 1); return true;
    case "field-sizing-fixed": setField(p, "fieldSizing", 0); return true;
    case "overflow-anchor-auto": setField(p, "overflowAnchor", 0); return true;
    case "overflow-anchor-none": setField(p, "overflowAnchor", 1); return true;
    case "overflow-anchor-end": setField(p, "overflowAnchor", 2); return true;
    // text-align: record field textAlign (0 left, 1 center, 2 right; start / end as LTR); justify is Web only and takes textAlign's conflict bit
    case "text-left": case "text-start": setField(p, "textAlign", TEXT_ALIGN.left); return true;
    case "text-center": setField(p, "textAlign", TEXT_ALIGN.center); return true;
    case "text-right": case "text-end": setField(p, "textAlign", TEXT_ALIGN.right); return true;
    case "text-justify": setWebOver(p, "text-align", "justify", "textAlign"); return true;
    // white-space (pre / pre-wrap / pre-line are values 2-4 of record field whitespace; break-spaces is Web only and takes whitespace's conflict bit)
    case "whitespace-pre": case "whitespace-pre-wrap": case "whitespace-pre-line": setField(p, "whitespace", WHITESPACE[cls.slice(11)]!); return true;
    case "whitespace-break-spaces": setWebOver(p, "white-space", "break-spaces", "whitespace"); return true;
    // overflow-wrap / word-break (record fields overflowWrap, wordBreak)
    case "break-normal": setField(p, "overflowWrap", OVERFLOW_WRAP.normal); setField(p, "wordBreak", WORD_BREAK.normal); return true;
    case "break-words": case "wrap-break-word": setField(p, "overflowWrap", OVERFLOW_WRAP["break-word"]); return true;
    case "wrap-anywhere": setField(p, "overflowWrap", OVERFLOW_WRAP.anywhere); return true;
    case "wrap-normal": setField(p, "overflowWrap", OVERFLOW_WRAP.normal); return true;
    case "break-all": setField(p, "wordBreak", WORD_BREAK["break-all"]); return true;
    case "break-keep": setField(p, "wordBreak", WORD_BREAK["keep-all"]); return true;
    case "whitespace-normal": setField(p, "whitespace", 0); return true;
    case "whitespace-nowrap": setField(p, "whitespace", 1); return true;
    case "text-ellipsis": setField(p, "textOverflow", 1); return true;
    case "text-clip": setField(p, "textOverflow", 0); return true;
    // truncate = overflow: hidden + text-overflow: ellipsis + white-space: nowrap
    case "truncate":
      setField(p, "overflowX", OVERFLOW.hidden); setField(p, "overflowY", OVERFLOW.hidden); setField(p, "textOverflow", 1); setField(p, "whitespace", 1); return true;
    case "font-thin": case "font-extralight": case "font-light": case "font-normal": case "font-medium": case "font-semibold": case "font-bold": case "font-extrabold": case "font-black":
      setField(p, "weight", FONT_WEIGHT[cls.slice(5)]!); return true;
    // font-variant-numeric: record field, same on all targets (one property, later wins)
    case "tabular-nums": case "lining-nums": case "oldstyle-nums": case "proportional-nums": case "slashed-zero": case "normal-nums":
      setField(p, "fontVariantNumeric", FONT_VARIANT_NUMERIC[cls === "normal-nums" ? "normal" : cls]!); return true;
    // overflow: one field per axis, normalized after merging by CSS computed-value rules (UiStyle.finish in uistyle.ts: if one axis is not visible,
    // the other's visible becomes auto; an axis with auto is a scroll container, the hidden axis is locked; both hidden only clips)
    case "overflow-auto": case "overflow-scroll": setField(p, "overflowX", OVERFLOW.auto); setField(p, "overflowY", OVERFLOW.auto); return true;
    case "overflow-hidden": setField(p, "overflowX", OVERFLOW.hidden); setField(p, "overflowY", OVERFLOW.hidden); return true;
    case "overflow-visible": setField(p, "overflowX", OVERFLOW.visible); setField(p, "overflowY", OVERFLOW.visible); return true;
    case "overflow-y-auto": case "overflow-y-scroll": setField(p, "overflowY", OVERFLOW.auto); return true;
    case "overflow-y-hidden": setField(p, "overflowY", OVERFLOW.hidden); return true;
    case "overflow-y-visible": setField(p, "overflowY", OVERFLOW.visible); return true;
    case "overflow-x-auto": case "overflow-x-scroll": setField(p, "overflowX", OVERFLOW.auto); return true;
    case "overflow-x-hidden": setField(p, "overflowX", OVERFLOW.hidden); return true;
    case "overflow-x-visible": setField(p, "overflowX", OVERFLOW.visible); return true;
    case "object-fill": case "object-contain": case "object-cover": case "object-none": case "object-scale-down":
      setField(p, "objectFit", OBJECT_FIT[cls.slice(7)]!); return true;
    case "shadow-xs": setField(p, "shadow", SHADOW.xs); return true;
    case "shadow-sm": setField(p, "shadow", SHADOW.sm); return true;
    case "shadow-md": setField(p, "shadow", SHADOW.md); return true;
    case "shadow-lg": setField(p, "shadow", SHADOW.lg); return true;
    case "shadow-xl": setField(p, "shadow", SHADOW.xl); return true;
    case "shadow-2xl": setField(p, "shadow", SHADOW["2xl"]); return true;
    case "shadow-none": setField(p, "shadow", SHADOW.none); return true;
  }
  if ((m = /^items-(start|center|end|stretch|baseline)$/.exec(cls))) { setField(p, "align", ALIGN[m[1]!]!); return true; }
  if ((m = /^justify-(start|center|end|between|around|evenly)$/.exec(cls))) { setField(p, "justify", JUSTIFY[m[1]!]!); return true; }
  if ((m = /^(w|h|size)-(.+)$/.exec(cls))) {
    const axes = m[1] === "size" ? ["w", "h"] : [m[1]];
    const key = m[2];
    // fit / min / max: fit-content, min-content, max-content; screen and dvw … lvh: the viewport (d / s / l are the same in a desktop window)
    let l = key === "fit" ? { mode: SIZE.fit, v: 0, scale: 0 } : key === "min" ? { mode: SIZE.min, v: 0, scale: 0 }
      : key === "max" ? { mode: SIZE.max, v: 0, scale: 0 } : key === "auto" ? { mode: SIZE.auto, v: 0, scale: 0 }
      : m[1] === "size" ? undefined : viewportKey(m[1]!, key!);
    if (l === undefined) l = lengthOrPct(key!);
    if (l === undefined) return false;
    for (const axis of axes) setLen(p, axis!, axis === "w" ? "wMode" : "hMode", l);
    return true;
  }
  // min-w-* / min-h-* (min-w-0 removes the automatic minimum size), max-w-* / max-h-* (none removes the limit)
  if ((m = /^(min|max)-(w|h)-(.+)$/.exec(cls))) {
    const f = m[1] + m[2]!.toUpperCase();
    const key = m[3];
    let l;
    if ((key === "none" && m[1] === "max") || (key === "auto" && m[1] === "min")) l = { mode: LEN.auto, v: 0, scale: 0 };
    else if (f === "maxW" && MAX_W[key!] !== undefined) l = pxLen(MAX_W[key!]!, REM);
    else l = viewportKey(m[2]!, key!) ?? lengthOrPct(key!);
    if (l === undefined) return false;
    setLen(p, f, `${f}Mode`, l);
    return true;
  }
  if ((m = /^basis-(.+)$/.exec(cls))) {
    const l = m[1] === "auto" ? { mode: LEN.auto, v: 0, scale: 0 } : lengthOrPct(m[1]!);
    if (l === undefined) return false;
    setLen(p, "basis", "basisMode", l);
    return true;
  }
  if ((m = /^self-(auto|start|center|end|stretch|baseline)$/.exec(cls))) { setField(p, "self", m[1] === "auto" ? 0 : ALIGN[m[1]!]! + 1); return true; }
  if ((m = /^content-(normal|start|center|end|between|around|evenly|stretch)$/.exec(cls))) { setField(p, "alignContent", CONTENT[m[1]!]!); return true; }
  // inset-* / inset-x-* / inset-y-* / top-* / right-* / bottom-* / left-* (a leading - negates)
  if ((m = /^(-?)(inset-x|inset-y|inset|top|right|bottom|left)-(.+)$/.exec(cls))) {
    const l = m[3] === "auto" ? { mode: LEN.auto, v: 0, scale: 0 } : lengthOrPct(m[3]!);
    if (l === undefined || (m[1] === "-" && (l.mode === LEN.auto || l.mode === LEN.calc))) return false;
    for (const side of INSET_SIDES[m[2]!]!) setLen(p, `inset${side}`, `inset${side}Mode`, m[1] === "-" ? { ...l, v: -l.v } : l);
    return true;
  }
  // small typography and layout items (not native: Web only; those sharing a conflict bit with a same-named native field use setWebOver)
  // text decoration and italic: record fields, same on all targets
  if ((m = /^(underline|no-underline|line-through|overline)$/.exec(cls))) { setField(p, "textDecoration", TEXT_DECORATION[m[1] === "no-underline" ? "none" : m[1]!]!); return true; }
  if (cls === "italic" || cls === "not-italic") { setField(p, "fontStyle", cls === "italic" ? 1 : 0); return true; }
  // vertical-align and text-decoration-* (native fields, not inherited; effective on inline pieces)
  if ((m = /^align-(baseline|sub|super|top|middle|bottom|text-top|text-bottom)$/.exec(cls))) { setField(p, "verticalAlign", VERTICAL_ALIGN.indexOf(m[1]!)); setField(p, "verticalAlignLen", 0); return true; }
  if ((m = /^(-?)align-\[(-?\d+(?:\.\d+)?)px\]$/.exec(cls))) { setField(p, "verticalAlign", 8); setField(p, "verticalAlignLen", (m[1] ? -1 : 1) * Number(m[2])); return true; }
  if ((m = /^decoration-(solid|double|dotted|dashed|wavy)$/.exec(cls))) { setField(p, "textDecorationStyle", DECORATION_STYLE.indexOf(m[1]!)); return true; }
  if ((m = /^decoration-(auto|from-font|0|1|2|4|8|\[\d+(?:\.\d+)?px\])$/.exec(cls))) {
    setField(p, "textDecorationThickness", m[1] === "auto" || m[1] === "from-font" ? -1 : Number(m[1]!.replace(/[\[\]px]/g, "")));
    return true;
  }
  if ((m = /^underline-offset-(auto|0|1|2|4|8|\[-?\d+(?:\.\d+)?px\])$/.exec(cls))) {
    setField(p, "textUnderlineOffset", m[1] === "auto" ? UNDERLINE_OFFSET_AUTO : Number(m[1]!.replace(/[\[\]px]/g, "")));
    return true;
  }
  if ((m = /^decoration-(.+)$/.exec(cls))) {
    const c = colorOf(m[1]!);
    if (c !== undefined) { setColor(p, "textDecorationColor", c, out); return true; }
  }
  if ((m = /^(inline-flex|inline-block|inline)$/.exec(cls))) { setWebOver(p, "display", m[1]!, "display"); return true; }
  // CSS grid (at most MAX_GRID_TRACKS tracks, a u8 field with room to spare): display grid, N even tracks (repeat(N, minmax(0, 1fr)); none = 0) and item spans (0 = 1, full = -1);
  // the native layout (taffy) and the Web (css.ts) read the same fields
  if (cls === "grid") { setField(p, "display", DISPLAY.grid); return true; }
  if ((m = /^grid-(cols|rows)-(?:(\d+)|none)$/.exec(cls))) {
    const n = m[2] === undefined ? 0 : Number(m[2]);
    if (n > MAX_GRID_TRACKS) return false;
    setField(p, m[1] === "cols" ? "gridCols" : "gridRows", n);
    return true;
  }
  if ((m = /^(col|row)-span-(?:(\d+)|full)$/.exec(cls))) {
    const n = m[2] === undefined ? 1 : Number(m[2]);
    if (n > MAX_GRID_TRACKS || n < 1 && m[2] !== undefined) return false;
    setField(p, m[1] === "col" ? "colSpan" : "rowSpan", m[2] === undefined ? -1 : n);
    return true;
  }
  if (cls === "sr-only") { setWeb(p, "@sr-only", "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border-width:0"); return true; }
  if (cls === "not-sr-only") { setWeb(p, "@sr-only", "position:static;width:auto;height:auto;padding:0;margin:0;overflow:visible;clip-path:none;white-space:normal"); return true; }
  // grow-2 / shrink-[2]: numbers (native grow / shrink fields)
  if ((m = /^(grow|shrink)-(\d+(?:\.\d+)?|\[\d+(?:\.\d+)?\])$/.exec(cls))) { setField(p, m[1]!, Number(m[2]!.replace(/[\[\]]/g, ""))); return true; }
  // cursor-*: native field cursor (index into CURSOR), inherited as in CSS; the host sets the window cursor from the effective value of the element under the pointer
  if ((m = /^cursor-([a-z-]+)$/.exec(cls)) && CURSOR.includes(m[1]!)) { setField(p, "cursor", CURSOR.indexOf(m[1]!)); return true; }
  // interaction hints (not native: Web only)
  // select-* (native field userSelect, 0 auto, 1 none, 2 text, 3 all; inherited as in CSS; inside an input auto is text, a button is none)
  if ((m = /^select-(none|text|all|auto)$/.exec(cls))) { setField(p, "userSelect", ["auto", "none", "text", "all"].indexOf(m[1]!)); return true; }
  // caret-<color> (native field caretColor, inherited as in CSS; when unset uses the theme token caret, else the text color)
  if ((m = /^caret-(.+)$/.exec(cls))) {
    const c = colorOf(m[1]!);
    if (c !== undefined) { setColor(p, "caretColor", c, out); return true; }
  }
  if ((m = /^resize(?:-(none|x|y))?$/.exec(cls))) { setWeb(p, "resize", RESIZE[m[1] ?? ""] ?? "both"); return true; }
  if ((m = /^overscroll(?:-(x|y))?-(auto|contain|none)$/.exec(cls))) {
    const value = OVERSCROLL[m[2]!]!;
    if (m[1] !== "y") setField(p, "overscrollBehaviorX", value);
    if (m[1] !== "x") setField(p, "overscrollBehaviorY", value);

    return true;
  }
  if ((m = /^touch-(auto|none|manipulation|pan-x|pan-y|pinch-zoom)$/.exec(cls))) { setWeb(p, "touch-action", m[1]!); return true; }
  // font-[550]: any weight (native weight field); font-mono / font-sans / font-<theme name>: font stack (Web only)
  if ((m = /^font-\[(\d+)\]$/.exec(cls))) {
    const w = Number(m[1]);
    if (!(w >= 1 && w <= 1000)) return false;
    setField(p, "weight", w);
    return true;
  }
  // font-sans / font-mono / theme families: the Web gets the whole font stack; native gets the fontFamily field (inherited), picking an embedded font by the generic family in the stack.
  // serif has no embedded font: stays Web only and takes fontFamily's conflict bit (native writes sans)
  if ((m = /^font-([a-z][\w-]*)$/.exec(cls)) && SC.fontFamily.has(m[1]!)) {
    const stack = SC.fontFamily.get(m[1]!);
    // a family with bundled fonts: native is the family number, the Web a stack starting with the @font-face family name
    const own = SC.fonts.get(m[1]!);
    const v = own !== undefined ? own.id : fontFamilyField(stack!);
    if (v === undefined) setWebOver(p, "font-family", stack!, "fontFamily");
    else { setField(p, "fontFamily", v); setWeb(p, "font-family", stack!); }
    return true;
  }
  // letter spacing: tracking-tight … (em, inherited; all targets)
  if ((m = /^tracking-(tighter|tight|normal|wide|wider|widest)$/.exec(cls))) {
    setField(p, "letterSpacing", TRACKING[m[1]!]!);
    return true;
  }
  // line height: leading-none … loose are multiples of the font size (CSS unitless line-height), leading-3 … 10 and [Npx] are px; when written it overrides the line height from text-*
  if ((m = /^leading-(.+)$/.exec(cls))) {
    const key = m[1];
    if (LEADING[key!] !== undefined) {
      setField(p, "leadingMode", LEADING_MODE.factor);
      setField(p, "leading", LEADING[key!]!);
      return true;
    }
    // leading-3 … 10 are rem (Tailwind: 0.75rem … 2.5rem)
    const n = /^\d+$/.test(key!) ? Number(key) : NaN;
    const l = n >= 3 && n <= 10 ? pxLen(n * 4, REM) : /^\[/.test(key!) ? arbitrary(key!, false) : undefined;
    if (l === undefined) return false;
    setField(p, "leadingMode", LEADING_MODE.px);
    setLen(p, "leading", "", l);
    return true;
  }
  // gap, margin, padding: scale and arbitrary values (percent, vw, vh, calc too)
  if ((m = /^gap-(?:(x|y)-)?(.+)$/.exec(cls))) {
    const l = len(m[2]!, true);
    if (l === undefined) return false;
    if (m[1] !== "y") setLen(p, "gapX", "gapXMode", l, true);
    if (m[1] !== "x") setLen(p, "gapY", "gapYMode", l, true);
    return true;
  }
  // Store the inset source in the padding mode and the optional additive points in the value.
  // This preserves normal per-edge conflicts, variants and overrides, including px-safe / py-safe.
  if ((m = /^p([trblxy])-(safe|keyboard)(?:-\[(\d+(?:\.\d+)?)px\])?$/.exec(cls))) {
    const keyboard = m[2] === "keyboard";
    const extra = Number(m[3] ?? 0);
    if ((keyboard && m[1] !== "b") || !Number.isFinite(extra)) return false;
    for (const side of SIDES[m[1]!]!) {
      const field = "pad" + side;
      setLen(p, field, field + "Mode", { mode: keyboard ? PAD_MODE.keyboard : PAD_MODE.safe, v: extra, scale: 0 }, true);
    }
    return true;
  }
  // auto margin (native field: margin mode PAD_MODE.auto, value 0; same conflict bit as ml-2, later wins)
  if ((m = /^m(x|y|t|r|b|l)?-auto$/.exec(cls))) {
    for (const side of SIDES[m[1] ?? ""]!) { setField(p, "mar" + side + "Mode", PAD_MODE.auto); setField(p, "mar" + side, 0); }
    return true;
  }
  // margins may be negative (-ml-1), padding not; calc takes no minus sign (as inset)
  if ((m = /^(-?)(p|m)(x|y|t|r|b|l)?-(.+)$/.exec(cls))) {
    let l = len(m[4]!, true);
    if (l === undefined || (m[1] === "-" && (m[2] === "p" || l.mode === UNIT.calc))) return false;
    if (m[1] === "-") l = { ...l, v: -l.v };
    for (const s of SIDES[m[3] ?? ""]!) {
      const f = (m[2] === "p" ? "pad" : "mar") + s;
      setLen(p, f, f + "Mode", l, true);
    }
    return true;
  }
  if ((m = /^text-(.+)$/.exec(cls)) && SC.fontSize.has(m[1]!)) {
    const [size, lh] = SC.fontSize.get(m[1]!)!;
    setField(p, "fontSize", size);
    setField(p, "lineHeight", lh);
    setScale(p, "fontSize", SC.fontSizeUnits.get(m[1]!) ?? 0);
    return true;
  }
  // ring: width / color, ring-offset: width / color (the compositor strokes two rings outside the border box, like Tailwind's box-shadow form)
  if ((m = /^ring-offset(?:-(.+))?$/.exec(cls))) {
    const key = m[1] ?? "";
    const c = colorOf(key);
    if (c !== undefined) { setColor(p, "ringOffsetColor", c, out); return true; }
    const w = /^\d+$/.test(key) ? pxOf(RING_WIDTH[key]) : /^\[/.test(key) ? arbitrary(key, false) : undefined;
    if (w === undefined || key === "") return false;
    setLen(p, "ringOffsetW", "", w);
    return true;
  }
  if ((m = /^ring(?:-(.+))?$/.exec(cls))) {
    const key = m[1] ?? "";
    const c = colorOf(key);
    if (c !== undefined) { setColor(p, "ringColor", c, out); return true; }
    const w = key === "" || /^\d+$/.test(key) ? pxOf(RING_WIDTH[key]) : /^\[/.test(key) ? arbitrary(key, false) : undefined;
    if (w === undefined) return false;
    setLen(p, "ringW", "", w);
    return true;
  }
  // paint and line width of <Path> (style fields fill / stroke / strokeWidth, inherited as in SVG): fill-none / fill-current / fill-<color>,
  // stroke-none / stroke-current / stroke-<color>, stroke-0 / 1 / 2, stroke-[1.5] (user units, as Tailwind). fill-mode-* is animation, not here
  if ((m = /^(fill|stroke)-(.+)$/.exec(cls)) && !cls.startsWith("fill-mode-")) {
    const field = m[1];
    if (m[2] === "none") { setField(p, field!, PAINT_NONE); return true; }
    if (m[2] === "current") { setField(p, field!, PAINT_CURRENT); return true; }
    if (field === "stroke" && /^\d+$/.test(m[2]!)) { setField(p, "strokeWidth", Number(m[2])); return true; }
    const w = field === "stroke" ? /^\[(\d*\.?\d+)(?:px)?\]$/.exec(m[2]!) : null;
    if (w) { setField(p, "strokeWidth", Number(w[1])); return true; }
    const c = colorOf(m[2]!);
    if (c !== undefined) { setColor(p, field!, c, out); return true; }
  }
  if ((m = /^(bg|text|border)-(.+)$/.exec(cls))) {
    const c = colorOf(m[2]!);
    if (c !== undefined) {
      setColor(p, m[1] === "bg" ? "bg" : m[1] === "text" ? "color" : "borderColor", c, out);
      return true;
    }
  }
  // single-side border border-t / border-b-2 / border-x-0 …: fields borderT/R/B/L (px), one mask3 bit each; a written side overrides the four-side border-*
  // regardless of order (as on the Web, where side rules come after all-side rules)
  if ((m = /^border-(t|r|b|l|x|y)(?:-(\d+))?$/.exec(cls)) && BORDER_WIDTH[m[2] ?? ""] !== undefined) {
    for (const side of BORDER_SIDES[m[1]!]!) setField(p, "border" + side, BORDER_WIDTH[m[2] ?? ""]!);
    return true;
  }
  if ((m = /^border(?:-(\d+))?$/.exec(cls)) && BORDER_WIDTH[m[1] ?? ""] !== undefined) { setField(p, "borderW", BORDER_WIDTH[m[1] ?? ""]!); return true; }
  // hairline: 1 device pixel (0.5 px at screen scale 2); arbitrary border-[2px] / [0.1rem] / [1dpx]
  if (cls === "border-hairline") { setLen(p, "borderW", "", pxLen(1, DPX)); return true; }
  if ((m = /^border-(\[.+\])$/.exec(cls))) {
    const l = arbitrary(m[1]!, false);
    if (l === undefined) return false;
    setLen(p, "borderW", "", l);
    return true;
  }
  // single-side / single-corner radius rounded-t-lg / rounded-tl-[10px] / rounded-s …: fields radiusTL/TR/BR/BL, one mask4 bit each; a written corner overrides
  // the four-corner rounded-* regardless of order (as Tailwind, where corner rules come after rounded-*); rounded-* in a higher variant order (hover:rounded-none) overrides them again
  if ((m = /^rounded-(tl|tr|br|bl|ss|se|ee|es|t|r|b|l|s|e)(?:-(.+))?$/.exec(cls))) {
    const key = m[2] ?? "";
    let l;
    if (SC.radius.has(key)) l = pxLen(SC.radius.get(key)!, SC.radiusUnits.get(key) ?? 0);
    else if (key.startsWith("[")) l = arbitrary(key, false);
    if (l === undefined) return false;
    for (const k of CORNER_SIDES[m[1]!]!) setLen(p, CORNER_FIELDS[k]!, "", l);
    return true;
  }
  if ((m = /^rounded(?:-(.+))?$/.exec(cls)) && SC.radius.has(m[1] ?? "")) {
    setField(p, "radius", SC.radius.get(m[1] ?? "")!);
    setScale(p, "radius", SC.radiusUnits.get(m[1] ?? "") ?? 0);
    return true;
  }
  // arbitrary radius rounded-[6px] / [0.4rem] / [1dpx]
  if ((m = /^rounded-(\[.+\])$/.exec(cls))) {
    const l = arbitrary(m[1]!, false);
    if (l === undefined) return false;
    setLen(p, "radius", "", l);
    return true;
  }
  if ((m = /^opacity-(\d+)$/.exec(cls)) && OPACITY.includes(Number(m[1]))) { setField(p, "opacity", Number(m[1]) / 100); return true; }
  // pointer-events-none / auto (native field pointerEvents, 0 auto, 1 none; inherited as in CSS: unset nodes take the parent's effective value, hit testing skips nodes whose value is none)
  if ((m = /^pointer-events-(none|auto)$/.exec(cls))) { setField(p, "pointerEvents", m[1] === "none" ? 1 : 0); return true; }
  // touch-target: a finger hits the element as if it were `hit-min` of the theme long each way; layout, painting and the mouse do not change
  if (cls === "touch-target") {
    if (!SC.spacing.has("hit-min")) return false;
    setField(p, "touchMin", SC.spacing.get("hit-min")!);
    return true;
  }
  // visible / invisible (native field visibility, 0 visible, 1 hidden; inherited as in CSS: keeps layout, not painted or hit, a child writing visible paints)
  if (cls === "visible" || cls === "invisible") { setField(p, "visibility", cls === "invisible" ? 1 : 0); return true; }
  // line-clamp-<n> / line-clamp-[n] / line-clamp-none (Tailwind v4): field lineClamp (lines, 0 = none) plus overflow hidden;
  // native lays out and paints only the first n lines and ends the last with an ellipsis if text remains (same rule as truncate); the Web emits -webkit-box + -webkit-line-clamp (css.ts)
  if (cls === "line-clamp-none") {
    setField(p, "overflowX", OVERFLOW.visible); setField(p, "overflowY", OVERFLOW.visible); setField(p, "lineClamp", 0);
    return true;
  }
  if ((m = /^line-clamp-(\d+|\[\d+\])$/.exec(cls))) {
    const n = Number(m[1]!.startsWith("[") ? m[1]!.slice(1, -1) : m[1]);
    if (!(n >= 1 && n <= 255)) return false;
    setField(p, "overflowX", OVERFLOW.hidden); setField(p, "overflowY", OVERFLOW.hidden); setField(p, "lineClamp", n);
    return true;
  }
  // z-index (Tailwind scale 0-50, z-auto and arbitrary integers; minus prefix): affects painting and hit order among siblings only
  if (cls === "z-auto") { setField(p, "zIndex", 0); return true; }
  if ((m = /^(-?)z-(\d+|\[-?\d+\])$/.exec(cls))) {
    const raw = m[2]!.startsWith("[") ? Number(m[2]!.slice(1, -1)) : Number(m[2]);
    if (!m[2]!.startsWith("[") && ![0, 10, 20, 30, 40, 50].includes(raw)) return false;
    if (!Number.isSafeInteger(raw) || Math.abs(raw) > 2 ** 24) return false;
    setField(p, "zIndex", m[1] ? -raw : raw);
    return true;
  }
  if ((m = /^transition(?:-(.+))?$/.exec(cls)) && TRANSITION[m[1] ?? ""] !== undefined) {
    setField(p, "transition", TRANSITION[m[1] ?? ""]!);
    return true;
  }
  if ((m = /^duration-(.+)$/.exec(cls))) {
    const t = timeKey(m[1]!);
    if (t === undefined) return false;
    setField(p, "duration", Math.round(t));
    return true;
  }
  if ((m = /^ease-(linear|in|out|in-out)$/.exec(cls))) { setEase(p, "ease", EASE[m[1]!]!, [0, 0, 0, 0]); return true; }
  // theme animate-<name> come before the four built-ins (the theme can replace them)
  if ((m = /^animate-([\w-]+)$/.exec(cls)) && SC.animation.has(m[1]!)) return themeAnimation(p, m[1]!);
  if ((m = /^animate-(none|spin|ping|pulse|bounce)$/.exec(cls))) { setField(p, "animation", ANIMATION[m[1]!]!); return true; }
  return motionClass(p, cls) || transformClass(p, cls, out);
}

// ───────── Animation: delay, easing, tw-animate-css composable classes, theme keyframes ─────────

// time keys: integers (ms, Tailwind v4 duration-<n> / delay-<n>) or [Nms] / [Ns]
function timeKey(k: string): number | undefined {
  if (/^\d+$/.test(k)) return Number(k);
  const m = /^\[(.+)\]$/.exec(k);
  if (!m) return undefined;
  try {
    return parseTime(m[1]);
  } catch (e) {
    if (e instanceof MotionError) return undefined;
    throw e;
  }
}

// easing number and four parameters (ease / aEase group: the parameters follow the number's bit)
function setEase(p: StyleProps, field: string, code: number, q: readonly number[]): void {
  setField(p, field, code);
  const ks = field === "ease" ? ["ex1", "ey1", "ex2", "ey2"] : ["ax1", "ay1", "ax2", "ay2"];
  ks.forEach((k, j) => setField(p, k, q[j]!));
}

// theme animate-<name>: like the CSS animation shorthand, all six items besides the name are written (unset ones take CSS initial values)
function themeAnimation(p: StyleProps, name: string): boolean {
  const a = SC.animation.get(name)!;
  const def = SC.keyframes.get(a.name);
  if (def === undefined) throw new MotionError(`theme animation '${name}' uses keyframes '${a.name}' that the theme does not define`);
  if (KF === null) return false;
  setField(p, "animation", KF(def));
  setField(p, "aDuration", a.duration);
  setField(p, "aDelay", a.delay);
  setEase(p, "aEase", a.ease, a.p);
  setField(p, "aIter", a.iterations);
  setField(p, "aDir", a.direction);
  setField(p, "aFill", a.fill);
  return true;
}

// slide amount: 100% (own size) when omitted; full, fractions, spacing scale (rem scale follows the font scale: mode 2), [Npx] / [Nrem] / [N%]
// result { v, mode }: mode 0 px, 1 ratio of own size, 2 reference pixels (follows the font scale)
function slideAmount(k: string | undefined): { v: number; mode: number } | undefined {
  if (k === undefined || k === "full") return { v: 1, mode: 1 };
  const f = /^(\d+)\/(\d+)$/.exec(k);
  if (f && Number(f[2]) > 0) return { v: Number(f[1]) / Number(f[2]), mode: 1 };
  if (SC.spacing.has(k)) return { v: SC.spacing.get(k)!, mode: SC.spacingUnits.get(k) === REM ? 2 : 0 };
  const m = /^\[(\d+(?:\.\d+)?)(px|rem|%)\]$/.exec(k);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === "%" ? { v: n / 100, mode: 1 } : m[2] === "rem" ? { v: n * 16, mode: 2 } : { v: n, mode: 0 };
}

// tw-animate-css (https://github.com/Wombosvideo/tw-animate-css): animate-in / animate-out play once (Keyframes, fill forwards by default),
// fade-* / zoom-* / spin-* / slide-* set the start (enter) / end (exit); repeat-* / direction-* / fill-mode-* change count / direction / fill;
// duration-* / delay-* / ease-* apply to transitions and both of these animations (as tw-animate-css uses --tw-duration / --tw-ease).
// ease-spring[-smooth|-snappy|-bouncy] and ease-[cubic-bezier(…)] / ease-[spring(0.3)]: easing; a spring's duration is the visualDuration.
function motionClass(p: StyleProps, cls: string): boolean {
  let m: RegExpExecArray | null;
  switch (cls) {
    case "animate-in": setField(p, "animation", ANIM_ENTER); return true;
    case "animate-out": setField(p, "animation", ANIM_EXIT); return true;
    case "repeat-infinite": setField(p, "aIter", 0); return true;
    case "ease-initial": setEase(p, "ease", EASE_CSS, [0, 0, 0, 0]); return true;
  }
  if ((m = /^delay-(.+)$/.exec(cls))) {
    const t = timeKey(m[1]!);
    if (t === undefined) return false;
    setField(p, "delay", t);
    return true;
  }
  const spring = cls.startsWith("ease-spring-") ? SC.springs.get(cls.slice(12)) : undefined;
  if (spring) {
    const e = parseEasing("spring(" + spring[1] + ")");
    setEase(p, "ease", e.code, [spring[1], spring[0], 0, 0]);
    return true;
  }
  if ((m = /^ease-(spring(?:-smooth|-snappy|-bouncy|-gentle)?)$/.exec(cls)) || (m = /^ease-\[(.+)\]$/.exec(cls))) {
    const e = parseEasing(m[1]!.replace(/_/g, " "));
    setEase(p, "ease", e.code, e.p);
    return true;
  }
  if ((m = /^repeat-(\d+(?:\.\d+)?)$/.exec(cls)) && Number(m[1]) > 0) { setField(p, "aIter", Number(m[1])); return true; }
  if ((m = /^direction-(normal|reverse|alternate|alternate-reverse)$/.exec(cls))) { setField(p, "aDir", DIRECTION[m[1]!]!); return true; }
  if ((m = /^fill-mode-(none|forwards|backwards|both)$/.exec(cls))) { setField(p, "aFill", FILL[m[1]!]!); return true; }
  // fade-in[-N] (start opacity N%, 0 when omitted), zoom-in[-N] (start scale N%, 0 when omitted), spin-in[-N] (start rotation N degrees, 30 when omitted; a leading - negates)
  if ((m = /^(-?)(fade|zoom|spin)-(in|out)(?:-(\d+))?$/.exec(cls))) {
    const n = m[4] === undefined ? undefined : Number(m[4]);
    const io = m[3] === "in" ? "in" : "out";
    if (m[2] === "spin") {
      setField(p, io + "R", (m[1] === "-" ? -1 : 1) * (n ?? 30));
      return true;
    }
    if (m[1] === "-" || (n !== undefined && n > (m[2] === "fade" ? 100 : 1000))) return false;
    setField(p, io + (m[2] === "fade" ? "O" : "S"), n === undefined ? 0 : n / 100);
    return true;
  }
  // slide-in-from-{top,bottom,left,right}[-N], slide-out-to-…
  if ((m = /^slide-(in-from|out-to)-(top|bottom|left|right|start|end)(?:-(.+))?$/.exec(cls))) {
    const a = slideAmount(m[3]);
    if (a === undefined) return false;
    const side = m[2] === "start" ? "left" : m[2] === "end" ? "right" : m[2];
    const io = m[1] === "in-from" ? "in" : "out";
    const axis = side === "top" || side === "bottom" ? "Y" : "X";
    const sign = side === "top" || side === "left" ? -1 : 1;
    setField(p, io + axis, sign * a.v);
    setField(p, io + axis + "Mode", a.mode);
    return true;
  }
  return false;
}

// static transforms and outline
const ROTATE = [0, 1, 2, 3, 6, 12, 45, 90, 180];
const SCALE = [0, 50, 75, 90, 95, 100, 105, 110, 125, 150];
const RESIZE: Record<string, string> = { none: "none", x: "horizontal", y: "vertical" };
const OUTLINE_WIDTH: Record<string, number> = { 0: 0, 1: 1, 2: 2, 4: 4, 8: 8 };

function transformClass(p: StyleProps, cls: string, out: TokenOut): boolean {
  let m: RegExpExecArray | null;
  // translate-x-* / translate-y-* (px: spacing scale and [Npx], - negates; percentages of own size are not implemented): does not affect layout, only moves the box (like style={{ translateX }})
  if ((m = /^(-?)translate-(x|y)-(.+)$/.exec(cls))) {
    let l = len(m[3]!);
    const a = /^\[-(\d+(?:\.\d+)?)px\]$/.exec(m[3]!);
    if (l === undefined && a && m[1] === "") l = pxLen(-Number(a[1]));
    if (l === undefined) return false;
    setLen(p, m[2] === "x" ? "tx" : "ty", "", m[1] === "-" ? { ...l, v: -l.v } : l);
    return true;
  }
  // rotate-* (degrees, clockwise, about the box center; - negates; [Ndeg])
  if ((m = /^(-?)rotate-(.+)$/.exec(cls))) {
    const k = m[2];
    const a = /^\[(-?\d+(?:\.\d+)?)deg\]$/.exec(k!);
    const v = /^\d+$/.test(k!) && ROTATE.includes(Number(k)) ? Number(k) : a ? Number(a[1]) : undefined;
    if (v === undefined) return false;
    setField(p, "rotate", m[1] === "-" ? -v : v);
    return true;
  }
  // scale-* / scale-x-* / scale-y-* (percent; [1.5]; about the box center; negative not implemented)
  if ((m = /^scale-(?:(x|y)-)?(.+)$/.exec(cls))) {
    const k = m[2];
    const a = /^\[(\d+(?:\.\d+)?)\]$/.exec(k!);
    const v = /^\d+$/.test(k!) && SCALE.includes(Number(k)) ? Number(k) / 100 : a ? Number(a[1]) : undefined;
    if (v === undefined) return false;
    if (m[1] !== "y") setField(p, "scaleX", v);
    if (m[1] !== "x") setField(p, "scaleY", v);
    return true;
  }
  // outline: outline-none / outline-hidden remove it (there is no browser default focus outline here), outline (1 px, as Tailwind v4), outline-N / [Npx],
  // outline-offset-N, outline-{color} (text color when unset, like CSS currentColor). Solid only
  switch (cls) {
    case "outline-none": case "outline-hidden": setField(p, "outlineW", 0); return true;
    case "outline": setField(p, "outlineW", 1); return true;
  }
  if ((m = /^outline-offset-(.+)$/.exec(cls))) {
    const k = m[1];
    const w = /^\d+$/.test(k!) ? pxOf(OUTLINE_WIDTH[k!]) : /^\[/.test(k!) ? arbitrary(k!, false) : undefined;
    if (w === undefined) return false;
    setLen(p, "outlineOffset", "", w);
    return true;
  }
  if ((m = /^outline-(.+)$/.exec(cls))) {
    const k = m[1];
    const c = colorOf(k!);
    if (c !== undefined) { setColor(p, "outlineColor", c, out); return true; }
    const w = /^\d+$/.test(k!) ? pxOf(OUTLINE_WIDTH[k!]) : /^\[/.test(k!) ? arbitrary(k!, false) : undefined;
    if (w === undefined) return false;
    setLen(p, "outlineW", "", w);
    return true;
  }
  return false;
}


// ───────── Variants ─────────
//
// A record has a condition: it merges only when all req bits are present and all forbid bits absent in the node's state word (hover / active / focus / focus-visible / disabled and the aria-* / data-* attribute predicates) | the global
// environment word (dark, breakpoints sm … 2xl); rank sets the merge order (smaller first, later overrides earlier; equal ranks follow
// class writing order). rank is the sum of the variant bits, ordering CSS rules by variant bits as Tailwind v3 does: no variant (0) first, md:hover: after md:.

/**
 * State word bits (as S_* in crates/lapis/style-fields.json). 0-4 node states, 5-11 global environment (11 is window-inactive),
 * 12-31 attribute predicates used by the program. data-[state=X] takes no bit: compared by value (StyleCond.stateEq).
 */
export const STATE = {
  hover: 1 << 0, active: 1 << 1, focus: 1 << 2, focusVisible: 1 << 3, disabled: 1 << 4,
  dark: 1 << 5, sm: 1 << 6, md: 1 << 7, lg: 1 << 8, xl: 1 << 9, "2xl": 1 << 10, windowInactive: 1 << 11,
} ;
export const ATTR_BIT0 = 12;
export const MAX_ATTR_VARIANTS = 20;
/** Maximum distinct values of data-[state=X] (value numbers are u16; 0 means no condition / not a value written in the program). */
export const MAX_STATE_VALUES = 65535;
/**
 * Second state word bits (as H_* in uistyle.ts): 0-6 the node's own (focus-within, checked, structural: first / last / odd / even / empty),
 * 7 global environment (motion-reduce), 8-31 the group-* / peer-* predicates used by the program (derived from ancestor / preceding sibling state).
 */
export const STATE2 = {
  focusWithin: 1 << 0, checked: 1 << 1, first: 1 << 2, last: 1 << 3, odd: 1 << 4, even: 1 << 5, empty: 1 << 6, motionReduce: 1 << 7,
} ;
export const GROUP_BIT0 = 8;
export const MAX_GROUP_VARIANTS = 24;
export const MAX_GROUP_NAMES = 32;

// variant order (rank bits): as Tailwind v3 pseudoClassVariants (structural, checked, focus-within, hover … disabled), then group-*, peer-* (their
// rank adds the inner variant's), then aria, data, motion, dark, breakpoints (aria / data sort before dark)
const RANK: Record<string, number> = {
  first: 1, last: 2, only: 4, odd: 8, even: 16, empty: 32, checked: 64, "focus-within": 128,
  hover: 256, focus: 512, "focus-visible": 1024, active: 2048, enabled: 4096, disabled: 8192, group: 16384, peer: 32768,
  aria: 65536, data: 131072, "motion-safe": 262144, "motion-reduce": 524288, dark: 1048576,
  // window-inactive: right after dark, before breakpoints; variant bit sums stay distinct (only this one has a fraction)
  "window-inactive": 1048576.5,
  sm: 2097152, md: 4194304, lg: 8388608, xl: 16777216, "2xl": 33554432,
  "max-2xl": 67108864, "max-xl": 134217728, "max-lg": 268435456, "max-md": 536870912, "max-sm": 1073741824,
  starting: 0, ending: 0,
};
interface SimpleVariant {
  req?: number;
  forbid?: number;
  req2?: number;
  forbid2?: number;
}
const SIMPLE_VARIANTS: Record<string, SimpleVariant> = {
  hover: { req: STATE.hover }, focus: { req: STATE.focus }, "focus-visible": { req: STATE.focusVisible }, active: { req: STATE.active },
  enabled: { forbid: STATE.disabled }, disabled: { req: STATE.disabled }, dark: { req: STATE.dark },
  "window-inactive": { req: STATE.windowInactive },
  sm: { req: STATE.sm }, md: { req: STATE.md }, lg: { req: STATE.lg }, xl: { req: STATE.xl }, "2xl": { req: STATE["2xl"] },
  "max-sm": { forbid: STATE.sm }, "max-md": { forbid: STATE.md }, "max-lg": { forbid: STATE.lg }, "max-xl": { forbid: STATE.xl },
  "max-2xl": { forbid: STATE["2xl"] },
  "focus-within": { req2: STATE2.focusWithin }, checked: { req2: STATE2.checked },
  first: { req2: STATE2.first }, last: { req2: STATE2.last }, only: { req2: STATE2.first | STATE2.last }, odd: { req2: STATE2.odd },
  even: { req2: STATE2.even }, empty: { req2: STATE2.empty },
  "motion-reduce": { req2: STATE2.motionReduce }, "motion-safe": { forbid2: STATE2.motionReduce },
  starting: {},
};
// what may follow group- / peer-: one state bit of the node itself (hover, focus, focus-visible, active, disabled, focus-within, checked, structural, aria-* / data-*)
const OWN_LO = (STATE.hover | STATE.active | STATE.focus | STATE.focusVisible | STATE.disabled | 0xfffff000) >>> 0;
const OWN_HI = 0x7f;
// the aria-checked: kind (Tailwind v3 built-ins, equal to aria-checked="true")
const ARIA_BOOL = new Set(["busy", "checked", "disabled", "expanded", "hidden", "pressed", "readonly", "required", "selected"]);

/** Condition of a record: state word (req / forbid), second state word (req2 / forbid2), container query (reqContainer / forbidContainer) and rank. */
export interface StyleCond {
  req: number;
  forbid: number;
  rank: number;
  phase?: number;
  req2: number;
  forbid2: number;
  reqContainer: number;
  forbidContainer: number;
  /** data-[state=X]: index of X in StyleRegistry.stateValues + 1; 0 / absent means no condition */
  stateEq?: number;
}
/** One style record: condition plus properties. */
export interface StyleRec extends StyleCond {
  refs?: readonly number[];
  props: StyleProps;
}

const sameCond = (a: StyleCond, b: StyleCond): boolean =>
  a.req === b.req && a.forbid === b.forbid && (a.phase ?? 0) === (b.phase ?? 0) && a.rank === b.rank && a.req2 === b.req2 && a.forbid2 === b.forbid2 && (a.reqContainer ?? 0) === (b.reqContainer ?? 0) && (a.forbidContainer ?? 0) === (b.forbidContainer ?? 0) && (a.stateEq ?? 0) === (b.stateEq ?? 0);

/** Merge: properties set by src override dst (as UiStyle.merge in uistyle.ts). */
export function mergeProps(dst: StyleProps, src: StyleProps): void {
  for (const f of FIELDS) {
    if (UNIT_FIELDS.has(f)) continue;
    const g = FIELD_BIT[f] ?? f;
    const b2 = BIT2[g];
    const b3 = BIT3[g];
    const b4 = BIT4[g];
    const on = b2 !== undefined ? (src["mask2"]! >>> b2) & 1 : b3 !== undefined ? (src["mask3"]! >>> b3) & 1
      : b4 !== undefined ? (src["mask4"]! >>> b4) & 1 : (src["mask"]! >>> BIT[g]!) & 1;
    // group / peer marks are name bit sets: OR them (`group group/row` has both)
    if (on) dst[f] = f === "groups" || f === "peers" ? (dst[f]! | src[f]!) >>> 0 : src[f]!;
  }
  // rem / dpx bits: the groups set by src take src's (as UiStyle.merge in uistyle.ts)
  dst["remM"] = ((dst["remM"]! & ~src["mask"]!) | src["remM"]!) >>> 0;
  dst["dpxM"] = ((dst["dpxM"]! & ~src["mask"]!) | src["dpxM"]!) >>> 0;
  dst["remM2"] = ((dst["remM2"]! & ~src["mask2"]!) | src["remM2"]!) >>> 0;
  dst["dpxM2"] = ((dst["dpxM2"]! & ~src["mask2"]!) | src["dpxM2"]!) >>> 0;
  // rem / dpx bits of single-corner radius: corners written by src take src's (as merge_text in ui/style.rs)
  let corners = 0;
  CORNER_FIELDS.forEach((f, k) => { if ((src["mask4"]! >>> BIT4[f]!) & 1) corners |= 0x11 << k; });
  dst["cornerScale"] = ((dst["cornerScale"]! & ~corners) | (src["cornerScale"]! & corners)) & 0xff;
  dst["mask"] = (dst["mask"]! | src["mask"]!) >>> 0;
  dst["mask2"] = (dst["mask2"]! | src["mask2"]!) >>> 0;
  dst["mask3"] = (dst["mask3"]! | src["mask3"]!) >>> 0;
  dst["mask4"] = (dst["mask4"]! | src["mask4"]!) >>> 0;
  const dstWeb = WEB.get(dst);
  const srcWeb = WEB.get(src);
  if (dstWeb !== undefined || srcWeb !== undefined) {
    // a later class resets the same native property (ml-2 after ml-auto): the earlier Web declaration is void
    const web: Record<string, string> = {};
    if (dstWeb !== undefined) {
      for (const property of Object.keys(dstWeb)) {
        const owner = WEB_OWNER[property];
        if (!(owner !== undefined && hasBit(src, owner))) web[property] = dstWeb[property]!;
      }
    }
    if (srcWeb !== undefined) for (const property of Object.keys(srcWeb)) web[property] = srcWeb[property]!;
    if (Object.keys(web).length) WEB.set(dst, web);
    else WEB.delete(dst);
  }
}
/** Whether the record's masks have this name's bit */
function hasBit(p: StyleProps, name: string): boolean {
  for (const [mask, table] of BIT_TABLES) {
    const bit = table[name];
    if (bit !== undefined) return ((p[mask]! >>> bit) & 1) === 1;
  }
  return false;
}

/**
 * Combines record groups (each the records of one class or style, in writing order) into one style: concatenate, stable sort by rank, merge adjacent records with equal conditions.
 * `combine` in crates/lapis/src/ui/style.rs is the same algorithm (class strings joined at run time), so a compile-time literal and the same string joined at run time
 * give the same result.
 */
export function combine(groups: readonly (readonly StyleRec[])[]): StyleRec[] {
  // stable sort (insertion sort, as native)
  const sorted: StyleRec[] = [];
  for (const g of groups) {
    for (const r of g) {
      let k = sorted.length;
      while (k > 0 && ((sorted[k - 1]!.phase ?? 0) > (r.phase ?? 0) || ((sorted[k - 1]!.phase ?? 0) === (r.phase ?? 0) && sorted[k - 1]!.rank > r.rank))) k--;
      sorted.splice(k, 0, r);
    }
  }
  const out: StyleRec[] = [];
  for (const r of sorted) {
    const last = out.length ? out[out.length - 1] : undefined;
    if (last && sameCond(last, r)) {
      // A later concrete field also replaces the token that supplied its old value.
      if (last.refs || r.refs) {
        const keep = (last.refs ?? []).filter(ref => !hasBit(r.props, tokenFields[ref >>> 16]!));
        last.refs = keep.concat(r.refs ?? []);
      }
      mergeProps(last.props, r.props);
    }
    else {
      const props = copyProps(r.props);
      const web = WEB.get(r.props);
      if (web !== undefined) WEB.set(props, web);
      out.push({ ...r, req: r.req, forbid: r.forbid, rank: r.rank, req2: r.req2, forbid2: r.forbid2, reqContainer: r.reqContainer ?? 0, forbidContainer: r.forbidContainer ?? 0, props });
    }
  }
  return out;
}

// splits a class at ':' into variants and utility (not at ':' inside [...])
export function splitVariants(cls: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < cls.length; i++) {
    const c = cls.charAt(i);
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) {
      parts.push(cls.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(cls.slice(start));
  return parts;
}

// ───────── Conflicts: a conflict inside one literal is a compile error; across sources the later write wins ─────────
//
// Conflicts are judged per "same property + same variant set": a property is one bit of mask / mask2 / mask3 / mask4 (padT, padL, font…), the variant is the condition of the class's first record
// (the dark record of a semantic color follows its class). group / peer marks are OR-ed and do not conflict. Across sources (array elements, a component's internal class and the caller's) the later write wins at run time
// by the same units: natively combine (within a rank later records override the fields of earlier ones), on the Web the atom keys (webAtoms in css.ts).

const BIT_TABLES: readonly (readonly [string, Record<string, number>])[] = [["mask", BIT], ["mask2", BIT2], ["mask3", BIT3], ["mask4", BIT4]];
const MARKER_BITS = new Set(["groups", "peers"]);

/** The property bits (mask bit names) a record's props set, in mask order. */
export function propertyBits(p: StyleProps): string[] {
  const out: string[] = [];
  for (const [mask, table] of BIT_TABLES) for (const name of Object.keys(table)) if ((p[mask]! >>> table[name]!) & 1) out.push(name);
  const web = WEB.get(p);
  if (web) for (const name of Object.keys(web)) if (WEB_OWNER[name] === undefined) out.push("web:" + name);
  return out;
}

/** A copy of `p` with only the property bit `name` set (the unit masks stay: they are read per field). */
export function onlyBit(p: StyleProps, name: string): StyleProps {
  const q = copyProps(p);
  q["mask"] = 0;
  q["mask2"] = 0;
  q["mask3"] = 0;
  q["mask4"] = 0;
  const web = WEB.get(p);
  if (name.startsWith("web:")) {
    const own: Record<string, string> = {};
    own[name.slice(4)] = web![name.slice(4)]!;
    WEB.set(q, own);
  } else if (web) for (const property of Object.keys(web)) if (WEB_OWNER[property] === name) setWeb(q, property, web[property]!);
  for (const [mask, table] of BIT_TABLES) {
    const bit = table[name];
    if (bit !== undefined) q[mask] = (1 << bit) >>> 0;
  }
  return q;
}

/** Variant identity includes the animation phase independently of rank. */
export function conditionKey(r: StyleCond): string {
  return [r.req, r.forbid, r.req2, r.forbid2, r.reqContainer ?? 0, r.forbidContainer ?? 0, r.rank, r.phase ?? 0, ...(r.stateEq ? [r.stateEq] : [])].join(",");
}

// property names in error messages (CSS spelling; unlisted ones use the field name)
const PROPERTY_NAMES: Record<string, string> = {
  display: "display", dir: "flex-direction", align: "align-items", justify: "justify-content", w: "width", h: "height", gapX: "column-gap",
  gapY: "row-gap", padT: "padding-top", padR: "padding-right", padB: "padding-bottom", padL: "padding-left", marT: "margin-top",
  marR: "margin-right", marB: "margin-bottom", marL: "margin-left", grow: "flex-grow", shrink: "flex-shrink", bg: "background-color",
  color: "color", borderColor: "border-color", borderW: "border-width", radius: "border-radius", radiusTL: "border-top-left-radius", radiusTR: "border-top-right-radius",
  radiusBR: "border-bottom-right-radius", radiusBL: "border-bottom-left-radius", shadow: "box-shadow", opacity: "opacity",
  font: "font-size", weight: "font-weight", leading: "line-height", position: "position", minW: "min-width", maxW: "max-width",
  minH: "min-height", maxH: "max-height", basis: "flex-basis", insetT: "top", insetR: "right", insetB: "bottom", insetL: "left",
  overflowX: "overflow-x", overflowY: "overflow-y", zIndex: "z-index", lineClamp: "line-clamp", pointerEvents: "pointer-events", touchMin: "touch-target", cursor: "cursor", visibility: "visibility",
  gridCols: "grid-template-columns", gridRows: "grid-template-rows", colSpan: "grid-column", rowSpan: "grid-row",
  userSelect: "user-select", caretColor: "caret-color", fill: "fill", stroke: "stroke", strokeWidth: "stroke-width",
  verticalAlign: "vertical-align", textDecorationColor: "text-decoration-color", textDecorationStyle: "text-decoration-style",
  textDecorationThickness: "text-decoration-thickness", textUnderlineOffset: "text-underline-offset",
};

/** Two classes of one literal set the same property under the same variants. */
export class UiClassConflictError extends UiStyleError {
  constructor(className: string, other: string, literal: string, props: readonly string[]) {
    super(className, literal);
    this.name = "UiClassConflictError";
    this.message = `class '${className}' conflicts with '${other}' in class literal "${literal}": both set ${props.map((p) => PROPERTY_NAMES[p] ?? p).join(", ")} with the same variants; keep one, or put the override in a later array element (class={["${other}", cond && "${className}"]}), where the later class wins`;
  }
}

/** The style table of one program: StyleIds are assigned in order of first use; 0 is the empty style. */
export class StyleRegistry {
  /** normalized literal to StyleId */
  ids: Map<string, number> = new Map();
  /** StyleId to records (number 0 is the empty style) */
  styles: { literal: string; recs: StyleRec[] }[] = [{ literal: "", recs: [] }];
  /** attribute predicates used ("aria-checked=true", "data-state=open", "data-active": just having the attribute); the k-th is state word bit ATTR_BIT0 + k */
  attrVariants: string[] = [];
  /** the X values used by data-[state=X]: the k-th has value number k + 1, matching when the node's data-state has that value; takes no state word bit */
  stateValues: string[] = [];
  /** names of group / peer ("" is the unnamed `group`): the k-th is bit k of the mark fields (groups / peers) */
  groupNames: string[] = [];
  /** group-* / peer-* predicates used: [kind (0 group, 1 peer), name bit, state word bit, second state word bit, data-state value number (0 none)]; the k-th is bit GROUP_BIT0 + k of the second state word */
  groupVariants: [number, number, number, number, number][] = [];
  scales: Scales;
  tokens: Map<string, StyleRec[]> = new Map();
  /** calc table: CALC_TERMS coefficients each (px, percent, vw, vh, rem); a length's value is the index */
  calcs: CalcTable = { list: [], index: new Map() };
  /** keyframes table: each a result of normalizeKeyframes in motion.ts; an animation value is KF_BASE + index */
  keyframes: KeyframesTable = { list: [], index: new Map() };

  constructor(theme?: ThemeInput) {
    this.scales = new Scales(theme);
  }

  /** Registers keyframes (result of normalizeKeyframes): returns the animation value (KF_BASE + index; equal keyframes, equal value). */
  keyframesIndex(kf: Keyframes): number {
    const key = JSON.stringify(kf);
    let k = this.keyframes.index.get(key);
    if (k === undefined) {
      k = this.keyframes.list.length;
      if (k >= MAX_KEYFRAMES) throw new MotionError(`more than ${MAX_KEYFRAMES} distinct keyframes in the program`);
      this.keyframes.list.push(kf);
      this.keyframes.index.set(key, k);
    }
    return KF_BASE + k;
  }

  /** The StyleId of a class literal. Throws UiStyleError for an unknown class. */
  styleOf(literal: string): number {
    const key = literal.trim().split(/\s+/).filter((c) => c !== "").join(" ");
    if (key === "") return 0;
    let id = this.ids.get(key);
    if (id !== undefined) return id;
    const recs = this.resolve(key);
    id = this.styles.length;
    if (id >= 0xffff) throw new UiStyleError(key.split(" ")[0]!, key, "more than 65535 distinct class literals");
    this.styles.push({ literal: key, recs });
    this.ids.set(key, id);
    return id;
  }

  /** The records of a class literal (not registered). Throws UiStyleError for an unknown class. */
  resolve(literal: string): StyleRec[] {
    const toks = literal.split(/\s+/).filter((c) => c !== "");
    const records = combine(toks.map((t) => this.token(t, literal)));
    if (records.some((r) => r.props["containerType"] === 1) && records.some((r) => [SIZE.fit, SIZE.min, SIZE.max].includes(r.props["wMode"]!))) {
      throw new UiStyleError("@container", literal, "inline-size container width cannot depend on content");
    }
    return records;
  }

  /**
   * Conflicts inside one class literal are errors: two classes with the same variants that set the same property. A later class that only
   * refines part of an earlier one (`p-4 pl-2`, `inset-0 top-2`: its properties are a strict subset) is allowed; the reverse (`pl-2 p-4`) and
   * equal sets (`p-2 p-4`, `text-sm text-base`) are not. Throws UiClassConflictError (unknown classes: UiStyleError).
   */
  checkLiteral(literal: string): void {
    const seen: { tok: string; cond: string; bits: Set<string> }[] = [];
    for (const tok of literal.split(/\s+/).filter((c) => c !== "")) {
      const recs = this.token(tok, literal);
      if (recs.length === 0) continue; // placeholder:<utility> carries no record (the host applies it)
      const cond = conditionKey(recs[0]!);
      const bits = new Set(recs.flatMap((r) => propertyBits(r.props)).filter((b) => !MARKER_BITS.has(b)));
      for (const prev of seen) {
        if (prev.cond !== cond) continue;
        const shared = [...bits].filter((b) => prev.bits.has(b));
        if (shared.length === 0) continue;
        if (bits.size < prev.bits.size && shared.length === bits.size) continue;
        throw new UiClassConflictError(tok, prev.tok, literal, shared);
      }
      seen.push({ tok, cond, bits });
    }
  }

  /** The Web-only classes of a literal: [{ className, property, reason }] (they have a CSS declaration but no native counterpart yet). */
  webOnly(literal: string): { className: string; property: string; reason: string }[] {
    const out: { className: string; property: string; reason: string }[] = [];
    for (const className of literal.split(/\s+/).filter((c) => c !== "")) {
      const found = new Set<string>();
      for (const r of this.token(className, literal)) for (const property of webOnlyProperties(r.props)) found.add(property);
      for (const property of found) out.push({ className, property, reason: WEB_ONLY[property] ?? "the native renderer has no counterpart" });
    }
    return out;
  }

  /** Is `cls` (one class, with variants) a Web-only class? Such classes are not in the native run-time class table. */
  isWebOnly(cls: string): boolean {
    return this.token(cls, cls).some((r) => webOnlyProperties(r.props).length > 0);
  }

  /** Does `cls` parse as one supported class (with variants)? Used to collect the run-time class table. */
  isClass(cls: string): boolean {
    try {
      this.token(cls, cls);
      return true;
    } catch (e) {
      if (e instanceof UiStyleError) return false;
      throw e;
    }
  }

  /** The records of one class with its variants (cached). */
  token(cls: string, literal: string): StyleRec[] {
    const hit = this.tokens.get(cls);
    if (hit) return hit;
    const parts = splitVariants(cls);
    const util = parts.pop()!;
    // placeholder:<utility>: the placeholder look of an <Input> / <TextArea>. It has no state bit; the host applies the
    // utility to the field while its placeholder is shown (host/native/adapter.ts), so here it is only validated and carries no record.
    const placeholder = parts.includes("placeholder");
    if (placeholder) {
      if (parts.length !== 1) throw new UiStyleError(cls, literal, "placeholder: cannot be combined with other variants");
      parts.length = 0;
    }
    let req = 0, forbid = 0, req2 = 0, forbid2 = 0, reqContainer = 0, forbidContainer = 0, rank = 0, stateEq = 0;
    let phase = 0;
    for (const v of parts) {
      if (v === 'starting' || v === 'ending') {
        if (phase) throw new UiStyleError(cls, literal, 'contradictory animation phases');
        phase = v === 'starting' ? 1 : 2;
        continue;
      }
      const c = this.variant(v, cls, literal);
      if (c === undefined) throw new UiStyleError(cls, literal, `unknown variant '${v}:'`);
      req |= c.req;
      forbid |= c.forbid;
      req2 |= c.req2;
      forbid2 |= c.forbid2;
      reqContainer |= c.reqContainer ?? 0;
      forbidContainer |= c.forbidContainer ?? 0;
      rank += c.rank;
      if (c.stateEq) {
        if (stateEq && stateEq !== c.stateEq) throw new UiStyleError(cls, literal, "contradictory variants");
        stateEq = c.stateEq;
      }
    }
    if ((req & forbid) !== 0 || (req2 & forbid2) !== 0 || (reqContainer & forbidContainer) !== 0) throw new UiStyleError(cls, literal, "contradictory variants");
    const props = emptyProps();
    const out = new TokenOut();
    // CSS variable syntax (bg-(--x), p-[var(--x)]) is not supported: neither target has arbitrary CSS variables; theme values are used by their theme names
    if (/\(--|\[var\(/.test(util)) throw new UiStyleError(cls, literal, "CSS variable values are not supported; use a theme token from lith.theme.ts or an arbitrary value such as [13px] / [#123456]");
    const saved = SC;
    const savedCalc = CALC;
    const savedKf = KF;
    SC = this.scales;
    CALC = this.calcs;
    KF = (kf: Keyframes): number => this.keyframesIndex(kf);
    let ok: boolean;
    try {
      // group / peer marks (`group`, `group/row`): the name bit goes into the groups / peers field
      const g = /^(group|peer)(?:\/([\w-]+))?$/.exec(util);
      if (g) {
        setField(props, g[1] === "group" ? "groups" : "peers", this.groupName(g[2] ?? "", cls, literal));
        ok = true;
      } else ok = util !== "" && applyClass(props, util, out);
    } catch (e) {
      if (e instanceof MotionError) throw new UiStyleError(cls, literal, e.message);
      throw e;
    } finally {
      SC = saved;
      CALC = savedCalc;
      KF = savedKf;
    }
    if (!ok) throw new UiStyleError(cls, literal, missingScale(util));
    if (placeholder) {
      this.tokens.set(cls, []);
      return [];
    }
    const recs: StyleRec[] = [{ req: req >>> 0, forbid: forbid >>> 0, phase, rank, req2: req2 >>> 0, forbid2: forbid2 >>> 0, reqContainer: reqContainer >>> 0, forbidContainer: forbidContainer >>> 0, ...(stateEq ? { stateEq } : {}), props }];
    // dark value of a semantic color: follows right after with the same rank and an extra dark condition (so a later class of the same group still overrides it, and hover: etc. still beat it)
    if (out.dark) {
      if ((req & STATE.dark) !== 0) mergeProps(props, out.dark);
      else recs.push({ req: (req | STATE.dark) >>> 0, forbid: forbid >>> 0, phase, rank, req2: req2 >>> 0, forbid2: forbid2 >>> 0, reqContainer: reqContainer >>> 0, forbidContainer: forbidContainer >>> 0, ...(stateEq ? { stateEq } : {}), props: out.dark });
    }
    if (util.startsWith("rounded-")) {
      const slot = radiusSlots.findIndex(k => util.endsWith("-" + k));
      if (slot >= 0) for (let i = 10; i < 15; i++)
        if (hasBit(props, tokenFields[i]!)) out.refs.push(i * 65536 + slot * 256);
    }
    if (util.startsWith("shadow-") && hasBit(props, "shadow")) {
      const slot = shadowSlots.findIndex(k => "shadow-" + k === util);
      if (slot >= 0) out.refs.push(15 * 65536 + slot * 256);
    }
    if (out.refs.length) recs[0]!.refs = out.refs;
    this.tokens.set(cls, recs);
    return recs;
  }

  private variant(v: string, cls: string, literal: string): StyleCond | undefined {
    const cq = /^@(max-)?([\w-]+)$/.exec(v);
    if (cq && this.scales.containers.has(cq[2]!)) {
      const names = [...this.scales.containers.keys()];
      const k = names.indexOf(cq[2]!);
      if (k >= 31) throw new UiStyleError(cls, literal, "at most 31 container sizes");
      return { req: 0, forbid: 0, req2: 0, forbid2: 0, reqContainer: ((cq[1] ? 0 : 1 << k) | 0x80000000) >>> 0, forbidContainer: cq[1] ? 1 << k : 0, rank: 2097152 + k };
    }
    const s = SIMPLE_VARIANTS[v];
    if (s) return { req: s.req ?? 0, forbid: s.forbid ?? 0, req2: s.req2 ?? 0, forbid2: s.forbid2 ?? 0, reqContainer: 0, forbidContainer: 0, rank: RANK[v]! };
    let m: RegExpExecArray | null;
    // group-<state>[/name], peer-<state>[/name]: <state> is one state bit of the node itself; the name follows the '/' after the last ']'
    if ((m = /^(group|peer)-(.+)$/.exec(v))) {
      let inner = m[2];
      let name = "";
      const slash = inner!.lastIndexOf("/");
      if (slash > inner!.lastIndexOf("]")) {
        name = inner!.slice(slash + 1);
        inner = inner!.slice(0, slash);
        if (!/^[\w-]+$/.test(name)) return undefined;
      }
      const c = /^(group|peer)-/.test(inner!) || (inner === "starting" || inner === "ending") ? undefined : this.variant(inner!, cls, literal);
      if (c === undefined || c.forbid !== 0 || c.forbid2 !== 0) return undefined;
      const one = (x: number): boolean => x !== 0 && (x & (x - 1)) === 0;
      const lo = (c.req & OWN_LO) >>> 0, hi = c.req2 & OWN_HI, st = c.stateEq ?? 0;
      // exactly one bit (only = first + last is two, not allowed), or exactly one data-state value (group-data-[state=open])
      if (lo !== c.req || hi !== c.req2) return undefined;
      if (st ? lo !== 0 || hi !== 0 : (lo === 0) === (hi === 0) || !one(lo + hi)) return undefined;
      const kind = m[1] === "group" ? 0 : 1;
      const nb = this.groupName(name, cls, literal);
      let k = this.groupVariants.findIndex((g) => g[0] === kind && g[1] === nb && g[2] === lo && g[3] === hi && g[4] === st);
      if (k < 0) {
        if (this.groupVariants.length === MAX_GROUP_VARIANTS) {
          throw new UiStyleError(cls, literal, `more than ${MAX_GROUP_VARIANTS} distinct group-* / peer-* variants in the program`);
        }
        k = this.groupVariants.length;
        this.groupVariants.push([kind, nb, lo, hi, st]);
      }
      return { req: 0, forbid: 0, req2: (1 << (GROUP_BIT0 + k)) >>> 0, forbid2: 0, reqContainer: 0, forbidContainer: 0, rank: RANK[m[1]!]! + c.rank };
    }
    let pred: string | undefined;
    let stateValue: string | undefined;
    let kind = "";
    if ((m = /^aria-([a-z]+)$/.exec(v)) && ARIA_BOOL.has(m[1]!)) {
      pred = `aria-${m[1]!}=true`;
      kind = "aria";
    } else if ((m = /^(aria|data)-\[([a-z][\w-]*)(?:=([^\]=]*))?\]$/.exec(v))) {
      if (m[1] === "aria" && m[3] === undefined) return undefined;
      pred = m[3] === undefined ? `${m[1]!}-${m[2]!}` : `${m[1]!}-${m[2]!}=${m[3]}`;
      kind = m[1]!;
      if (kind === "data" && m[2] === "state" && m[3] !== undefined) stateValue = m[3];
    } else if ((m = /^data-([a-z][\w-]*)$/.exec(v))) {
      pred = `data-${m[1]!}`;
      kind = "data";
    }
    if (pred === undefined) return undefined;
    // data-[state=X]: compared by value, takes no state word bit; data-[state] / data-state (just having the attribute) is still a bit predicate
    if (stateValue !== undefined) {
      const value = stateValue;
      let id = this.stateValues.indexOf(value) + 1;
      if (id === 0) {
        if (this.stateValues.length === MAX_STATE_VALUES) throw new UiStyleError(cls, literal, `more than ${MAX_STATE_VALUES} distinct data-state values in the program`);
        id = this.stateValues.push(value);
      }
      return { req: 0, forbid: 0, req2: 0, forbid2: 0, reqContainer: 0, forbidContainer: 0, stateEq: id, rank: RANK[kind]! };
    }
    let k = this.attrVariants.indexOf(pred);
    if (k < 0) {
      if (this.attrVariants.length === MAX_ATTR_VARIANTS) {
        throw new UiStyleError(cls, literal, `more than ${MAX_ATTR_VARIANTS} distinct aria-* / data-* variants in the program`);
      }
      k = this.attrVariants.length;
      this.attrVariants.push(pred);
    }
    return { req: (1 << (ATTR_BIT0 + k)) >>> 0, forbid: 0, req2: 0, forbid2: 0, reqContainer: 0, forbidContainer: 0, rank: RANK[kind]! };
  }

  // group / peer name to its bit in the mark field
  private groupName(name: string, cls: string, literal: string): number {
    let k = this.groupNames.indexOf(name);
    if (k < 0) {
      if (this.groupNames.length === MAX_GROUP_NAMES) throw new UiStyleError(cls, literal, `more than ${MAX_GROUP_NAMES} group / peer names in the program`);
      k = this.groupNames.length;
      this.groupNames.push(name);
    }
    return (1 << k) >>> 0;
  }

  /**
   * Arguments of registerGroupVariants: 4 numbers per group-* / peer-* predicate (kind, name bit, state word bit, second state word bit);
   * when a predicate looks at a data-state value the list starts with -5 and has 5 numbers each (the 5th is the value number).
   */
  groupTable(): number[] {
    if (this.groupVariants.some((g) => g[4] !== 0)) return [-5, ...this.groupVariants.flat()];
    return this.groupVariants.flatMap((g) => g.slice(0, 4));
  }

  /** Whether the style table uses the embedded monospace font (records with fontFamily = mono): only then the style module registers the lith-mono outlines */
  usesMono(first = 0): boolean {
    return this.styles.slice(first).some((s) => s.recs.some((r) => hasBit(r.props, "fontFamily") && r.props["fontFamily"] === FONT_FAMILY_FIELD.mono));
  }

  /** Table for class strings joined at run time: one StyleId per class (the single class's style). Returns [names (space separated), StyleIds]. */
  classTable(names: Iterable<string>): { names: string; ids: number[] } {
    const list = [...new Set(names)].sort();
    return { names: list.join(" "), ids: list.map((n) => this.styleOf(n)) };
  }

  /**
   * Arguments of registerStyles: [StyleId count S, breakpoints sm md lg xl 2xl (px), record count per StyleId (S numbers), records…];
   * each record is [req, forbid, rank, req2, forbid2, FIELDS…].
   */
  table(first = 0, calcBase = 0, frameBase = 0, append = false): number[] {
    const styles = this.styles.slice(first);
    // extended: with container conditions, or a record has non-zero values after the first SHORT_FIELDS fields (zIndex, mask4 and newer fields come after)
    // -8: records have one more condition, the data-state value number; written only when some record uses it, other programs' tables are unchanged
    const stated = styles.some(s => s.recs.some(r => r.stateEq));
    const phased = stated || styles.some(s => s.recs.some(r => r.phase));
    const tokens = phased || styles.some(s => s.recs.some(r => r.refs !== undefined));
    const extended = tokens || append || styles.some((s) => s.recs.some((r) => r.reqContainer || r.forbidContainer || (r.props["mask3"]! & EXTENDED_MASK3) ||
      serialize(r.props).slice(SHORT_FIELDS).some((v) => v !== 0)));
    const out: number[] = extended
      ? [-2, styles.length, ...this.scales.screens, this.scales.containers.size, ...this.scales.containers.values()]
      : [styles.length, ...this.scales.screens];
    if (tokens) {
      out[0] = stated ? -8 : phased ? -6 : -4;
      out.push(-colorSlots.length);
      for (const name of colorSlots) {
        const pair = this.scales.colors.get(name)!;
        out.push(pair.light, pair.dark ?? pair.light);
      }
    }
    for (const s of styles) out.push(s.recs.length);
    for (const s of styles) for (const r of s.recs) {
      if (tokens) out.push(r.refs?.length ?? 0, ...(r.refs ?? []));
      out.push(r.req, r.forbid, r.rank, r.req2, r.forbid2);
      if (extended) out.push(r.reqContainer ?? 0, r.forbidContainer ?? 0);
      if (phased) out.push(r.phase ?? 0);
      if (stated) out.push(r.stateEq ?? 0);
      out.push(...serialize(r.props).slice(0, extended ? FIELDS.length : SHORT_FIELDS));
    }
    // with calc, followed by [calc count C, C × CALC_TERMS coefficients]; with keyframes also [keyframe count K, serializeKeyframes of each]
    // (then the calc count is written even if 0)
    const nk = this.keyframes.list.length - frameBase;
    if (this.calcs.list.length > calcBase || nk > 0) out.push(this.calcs.list.length - calcBase, ...this.calcs.list.slice(calcBase).flat());
    if (nk > 0) {
      out.push(nk);
      for (const kf of this.keyframes.list.slice(frameBase)) out.push(...serializeKeyframes(kf));
    }
    return out;
  }

  /** Index of these coefficients (result of calcTerms) in the calc table, registering if absent (literal calc in style={{}}). */
  calcIndex(c: number[]): number {
    return calcIndexIn(this.calcs, c);
  }

}

/** Fields per record in the short (non-extended) table: the records written before container queries / zIndex. */
export const SHORT_FIELDS = 123;
/** Number of leading condition fields in a serialized record (req, forbid, rank, req2, forbid2). */
export const COND_FIELDS = 5;
/** Fixed header of the table: count + 5 breakpoints. */
export const TABLE_HEADER = 6;

/** mask3 bits 17–29 (container type and later fields): their fields lie beyond the first 123, so the table uses the extended layout. */
const EXTENDED_MASK3 = 0x3ffe0000;

/** The serialized record (FIELDS order). */
export function serialize(p: StyleProps): number[] {
  return FIELDS.map((f) => p[f]!);
}

// The build boundary carries normalized theme entries, never scanner state or font files.
// A new configuration starts a new registry, so cached keys never cross theme versions.
interface StyleConfig {
  springs: [string, [number, number]][];
  colors: [string, ColorPair][];
  spacing: [string, ScaleValue][];
  radius: [string, ScaleValue][];
  fontSize: [string, FontScaleValue][];
  fontFamily: [string, string][];
  fonts: string[];
  screens: number[];
  containers: [string, number][];
  keyframes: [string, Keyframes][];
  animation: [string, Animation][];
  frames: Keyframes[];
}

export function styleConfig(theme: ThemeInput | undefined, reg: StyleRegistry, frames = reg.keyframes.list): string {
  const config: StyleConfig = {
    springs: [...reg.scales.springs], colors: [...(theme?.colors ?? [])], spacing: [...(theme?.spacing ?? [])],
    radius: [...(theme?.radius ?? [])], fontSize: [...(theme?.fontSize ?? [])],
    fontFamily: [...(theme?.fontFamily ?? [])], fonts: [...reg.scales.fonts.keys()],
    screens: reg.scales.screens, containers: [...reg.scales.containers],
    keyframes: [...reg.scales.keyframes], animation: [...reg.scales.animation],
    frames,
  };
  return JSON.stringify(config);
}

/** @lithFactory */
export function createStyleSession(config: string, font: string): StyleLookup {
  const session = new StyleSession(config);
  session.font = font;
  return session;
}

export class StyleSession implements StyleLookup {
  font = "";
  needsMono = false;
  private batch(base: number, calc: number, frames: number, table: number[]): number[] {
    return [-3, base, calc, frames, this.reg.attrVariants.length, this.reg.groupVariants.length, ...table];
  }
  initialTable(): number[] { return this.batch(0, 0, 0, this.reg.table(0, 0, 0, true)); }
  inlineCalc(terms: number[]): number { return this.reg.calcIndex(terms); }
  attrVariants(): string[] { return this.reg.attrVariants; }
  stateValues(): string[] { return this.reg.stateValues; }
  groupCount(): number { return this.reg.groupVariants.length; }
  groupVariants(): number[] { return this.reg.groupTable(); }
  takeFont(): string {
    if (!this.needsMono) return "";
    const font = this.font;
    this.font = "";
    return font;
  }
  readonly reg: StyleRegistry;
  readonly encoded = new Map<string, number>();
  hits = 0;
  misses = 0;
  combinations = 0;

  constructor(config: string) {
    const c = JSON.parse(config) as StyleConfig;
    const fonts = new Map<string, AssetDescriptor[]>();
    for (const name of c.fonts) fonts.set(name, []);
    const reg = new StyleRegistry({
      springs: new Map(c.springs), colors: new Map(c.colors), spacing: new Map(c.spacing), radius: new Map(c.radius),
      fontSize: new Map(c.fontSize), fontFamily: new Map(c.fontFamily), fonts,
      containers: new Map(c.containers), keyframes: new Map(c.keyframes), animation: new Map(c.animation),
    });
    reg.scales.screens = c.screens;
    for (const kf of c.frames) reg.keyframesIndex(kf);
    this.reg = reg;
  }

  resolve(classes: string, publish: (table: number[]) => void): number {
    const reg = this.reg;
    const exact = reg.ids.get(classes);
    if (exact !== undefined) {
      this.hits++;
      return exact;
    }
    const key = classes.trim().replace(/\s+/g, " ");
    if (key === "") return 0;
    const hit = reg.ids.get(key);
    if (hit !== undefined) {
      this.hits++;
      return hit;
    }
    this.misses++;
    const base = reg.styles.length;
    const calc = reg.calcs.list.length;
    const frames = reg.keyframes.list.length;
    const attrs = reg.attrVariants.length;
    const states = reg.stateValues.length;
    const names = reg.groupNames.length;
    const groups = reg.groupVariants.length;
    const fresh = key.split(" ").filter(t => !reg.tokens.has(t));
    try {
      const recs = reg.resolve(key);
      for (const t of fresh) if (reg.isWebOnly(t)) throw new UiStyleError(t, key, "Web-only");
      reg.styles.push({ literal: key, recs });
      const table = reg.table(base, calc, frames, true);
      const signature = (calc === reg.calcs.list.length && frames === reg.keyframes.list.length
        ? table : reg.table(base, reg.calcs.list.length, reg.keyframes.list.length, true)).join(",");
      const existing = this.encoded.get(signature);
      if (existing !== undefined && calc === reg.calcs.list.length && frames === reg.keyframes.list.length
          && attrs === reg.attrVariants.length && states === reg.stateValues.length && groups === reg.groupVariants.length && names === reg.groupNames.length) {
        reg.styles.pop();
        reg.ids.set(key, existing);
        return existing;
      }
      if (base >= 65535) throw new Error("lapis: 65535 style capacity exhausted, restart the session");
      publish(this.batch(base, calc, frames, table));
      if (this.font && reg.usesMono(base)) this.needsMono = true;
      this.encoded.set(signature, base);
      reg.ids.set(key, base);
      if (key.includes(" ")) this.combinations++;
      return base;
    } catch (e) {
      // Discard speculative indices together with every token that could refer to them.
      for (const t of fresh) reg.tokens.delete(t);
      while (reg.calcs.list.length > calc) reg.calcs.index.delete(reg.calcs.list.pop()!.join(","));
      while (reg.keyframes.list.length > frames) reg.keyframes.index.delete(JSON.stringify(reg.keyframes.list.pop()!));
      reg.styles.length = base;
      reg.attrVariants.length = attrs;
      reg.stateValues.length = states;
      reg.groupNames.length = names;
      reg.groupVariants.length = groups;
      throw e;
    }
  }
}

export function addSemanticColors(colors: Map<string, ColorPair>): void {
  for (const name of Object.keys(semanticColors)) {
    const pair = semanticColors[name as keyof typeof semanticColors];
    colors.set(name, { light: parseInt(pair.light.slice(1).padEnd(8, "f"), 16), dark: parseInt(pair.dark.slice(1).padEnd(8, "f"), 16) });
  }
}
