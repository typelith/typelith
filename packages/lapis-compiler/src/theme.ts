import { resolveTextResource, type ResourceReader } from "#resources";
// Theme: our own Tailwind-style config, read at compile time and not part of the program. From the entry file's directory upward looks for
// `lith.theme.ts` (up to the project root; the first found wins); without one the default scales apply. The file looks like:
//
//   import type { Theme } from "@lapisui/core/native-test";         // optional: type checking in the editor
//   export default {
//     colors: {
//       brand: { 50: "#eef2ff", 500: "#6366f1" },    // bg-brand-50, text-brand-500 (a DEFAULT key gives bg-brand)
//       accent: "#f43f5e",                           // bg-accent
//       background: { light: "#ffffff", dark: "#09090b" },   // semantic color: light / dark values, switched by dark:
//       "muted-foreground": { light: "hsl(240 3.8% 46.1%)", dark: "hsl(240 5% 64.9%)" },
//     },
//     spacing: { 18: 72, sidebar: 240 },             // px: p-18, w-sidebar (added to / overriding the default scale)
//                                                    // one value per platform: { ios: 44, macos: 28, web: 36, "web-coarse": 44, default: 32 }; web-coarse is a browser on a touch screen
//     radius: { card: 10 },                          // rounded-card (DEFAULT gives rounded)
//     fontSize: { md: [15, 22] },                    // text-md: [size, line height] (px)
//     fontFamily: { mono: ["ui-monospace", "Menlo"], brand: "Inter, sans-serif" },  // font-mono, font-brand (Web only; native errors)
//     fonts: { sans: [inter, interItalic], mono: [mono], brand: [display] },  // bundled fonts: native and Web (see below)
//     screens: { sm: 600 },                          // breakpoints (px, only sm md lg xl 2xl)
//     containers: { md: 420, card: 300 },            // container query sizes (px): override the default 3xs…7xl or add names (@card:…), at most 31 in total
//     keyframes: {                                   // keyframes (Tailwind theme structure): from / to / "N%" / "0%, 100%"; properties are
//       wiggle: {                                    //   opacity, translateX / Y, scale(X / Y), rotate or a CSS transform string (translate…(),
//         "0%, 100%": { transform: "rotate(-3deg)" },//   scale…(), rotate()); a frame may set animationTimingFunction. Color keyframes are not implemented (error)
//         "50%": { transform: "rotate(3deg)" },
//       },
//     },
//     animation: { wiggle: "wiggle 1s ease-in-out infinite" },   // animate-wiggle: CSS animation shorthand
//   } satisfies Theme;
//
// Literals only: objects, arrays, strings, numbers (nothing is evaluated); `satisfies T` / `as const` are skipped. Colors: #rgb / #rgba / #rrggbb /
// #rrggbbaa, rgb(r g b [/ a]), hsl(h s% l% [/ a]) (commas accepted).
//
// Fonts: font imports at the top of the file (`import inter from "./fonts/Inter.ttf";`, one default import only)
// are referenced by name in fonts. The keys of fonts are family names: sans / mono replace the default system fonts (sans is the global default), other names add font-<name>.
// A value is one font import or a list (the faces of a family: regular, italic, bold…); the run time matches weight and italic by CSS rules. Imports resolve relative to the theme file,
// metadata is read (describeAsset in assets.ts) and the assets go into the bundle; this needs the theme file path and the app package directory (file / root of parseTheme).
// Host capabilities only through the seams (#sys, #sys/path); literals parse into our own tree (TObject uses JS object key order: integer keys ascending first, others in order of appearance; a duplicate key keeps its place
// with the later value); keyframes and animations are converted to motion.ts's Literal (dictionary) before being passed on.

import * as sys from "#sys";
import * as path from "#sys/path";
import { isPathUnderDir, posixDirname, posixJoin, posixNormalize, posixRelative, posixResolve } from "#logical-path";

export class ThemeError extends Error {}

import { MotionError, normalizeKeyframes, parseAnimationShorthand } from "./motion.js";
import type { Animation, Keyframes, Literal } from "./motion.js";
import { AssetError, assetKind, describeAsset, describeFontAsset, resolveAssetSpecifier } from "./assets.js";
import type { AssetDescriptor, AssetReader } from "./assets.js";
import { addSemanticColors, CONTAINER_NAMES, type ScaleValue, type FontScaleValue } from "./style.js";

export interface ThemeColor {
  light: number;
  /** value in dark mode (semantic colors); same as light when absent */
  dark?: number;
}
export interface Theme {
  springs: Map<string, [number, number]>;
  colors: Map<string, ThemeColor>;
  spacing: Map<string, ScaleValue>;
  /** `web-coarse` of spacing and fontSize: what a browser on a touch screen has instead. */
  coarseSpacing: Map<string, ScaleValue>;
  coarseFontSize: Map<string, FontScaleValue>;
  radius: Map<string, ScaleValue>;
  fontSize: Map<string, FontScaleValue>;
  /** breakpoints (px): only the names sm md lg xl 2xl (a dictionary: names come from the theme file) */
  screens: Record<string, number>;
  /** container query sizes (px): name to minimum content box width; overrides the default 3xs…7xl or adds names */
  containers: Map<string, number>;
  /** keyframes: name to the result of normalizeKeyframes in motion.ts */
  keyframes: Map<string, Keyframes>;
  /** animations: name to the result of parseAnimationShorthand in motion.ts */
  animation: Map<string, Animation>;
  /** font stacks (Web only): name to CSS font-family value */
  fontFamily: Map<string, string>;
  /** bundled fonts: family name to asset descriptions of the font files (describeAsset in assets.ts: VFS path, format, metadata of each face) */
  fonts: Map<string, AssetDescriptor[]>;
}

// ───────── Literals in the theme file ─────────

/** Object literal: keys in JS object enumeration order */
class TObject {
  private readonly keys: string[] = [];
  private readonly values = new Map<string, TValue>();
  set(key: string, v: TValue): void {
    if (!this.values.has(key)) this.keys.push(key);
    this.values.set(key, v);
  }
  get(key: string): TValue | undefined {
    return this.values.get(key);
  }
  /** order of Object.entries: array-index keys ascending first, others in insertion order */
  entries(): [string, TValue][] {
    const ints: string[] = [];
    const rest: string[] = [];
    for (const k of this.keys) (isArrayIndex(k) ? ints : rest).push(k);
    ints.sort((a, b) => Number(a) - Number(b));
    const out: [string, TValue][] = [];
    for (const k of ints) out.push([k, this.values.get(k)!]);
    for (const k of rest) out.push([k, this.values.get(k)!]);
    return out;
  }
}
/** Array literal */
class TArray {
  readonly items: TValue[] = [];
}
/** Reference to a name imported at the top of the file (a font in fonts) */
class TImport {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}
type TValue = string | number | TObject | TArray | TImport;

const isArrayIndex = (k: string): boolean => /^(0|[1-9][0-9]*)$/.test(k) && Number(k) <= 4294967294;

/** motion.ts's Literal (dictionaries and arrays); an import reference has no enumerable keys (an empty object) */
function toLiteral(v: TValue): Literal {
  if (typeof v === "string" || typeof v === "number") return v;
  if (v instanceof TArray) return v.items.map(toLiteral);
  const o: Record<string, Literal> = {};
  if (v instanceof TObject) for (const [k, x] of v.entries()) o[k] = toLiteral(x);
  return o;
}

const platforms = ["ios", "android", "macos", "windows", "linux", "web", "web-coarse", "default"] as const;
type Platform = Exclude<typeof platforms[number], "web-coarse" | "default">;

function select(value: TValue | undefined, platform: Platform): TValue | undefined {
  if (!(value instanceof TObject)) return value;
  const entries = value.entries();
  if (!entries.length || !entries.every(([k]) => platforms.some(p => p === k))) return value;
  return value.get(platform) ?? value.get("default");
}

/** What a browser on a touch screen takes instead (`@media (pointer: coarse)`, the key `web-coarse`): only lengths and font sizes, which are variables of the style sheet. */
function coarseValue(value: TValue | undefined, platform: Platform): TValue | undefined {
  return platform === "web" && value instanceof TObject ? value.get("web-coarse") : undefined;
}

function lengthValue(value: TValue | undefined, name: string): ScaleValue {
  if (typeof value === "number") return value;
  const match = typeof value === "string" && /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|dpx)$/.exec(value);
  if (!match) throw new ThemeError(name + " must be a number or a px, rem or dpx length");
  const n = Number(match[1]);
  if (match[2] === "px") return n;
  return match[2] === "rem" ? { px: n * 16, unit: "rem" } : { px: n, unit: "dpx" };
}

function fontScale(value: TValue, name: string): FontScaleValue {
  const key = "fontSize." + name, pair = value instanceof TArray ? value.items : [value, value];
  if (pair.length !== 2) throw new ThemeError(key + " must be a length or [size, lineHeight]");
  const size = lengthValue(pair[0], key);
  // Font and line height share a scale bit in the style record.
  const line = lengthValue(pair[1], key);
  return [size, typeof line === "number" ? line : line.px];
}

export interface ParseThemeOptions {
  platform?: Platform | undefined;
  readText?: TextReader | undefined;
  resolveText?: ResourceReader["resolveText"];
  /** path of the theme file (font imports in fonts resolve relative to it) */
  file?: string | undefined;
  /** app package directory (font VFS paths are relative to it) */
  root?: string | undefined;
  /**
   * Reading fonts in a native macro: reads project files through `MacroProject.readAsset`, registering them as linker-embedded assets; returns the `asset://` URI and bytes.
   * With it fonts do not touch the host file system (the macro sees the virtual /@app) and a face's path is this URI.
   */
  readAsset?: AssetReader | undefined;
}

const SCREEN_NAMES: readonly string[] = ["sm", "md", "lg", "xl", "2xl"];

/**
 * Parses the text of lith.theme.ts. Errors throw ThemeError (with the line number). file: path of the theme file (font imports resolve relative to it); root: app package
 * directory (font VFS paths are relative to it, as the macro option root for asset imports).
 */
export function parseTheme(text: string, options: ParseThemeOptions = {}): Theme {
  const th: Theme = { springs: new Map(), colors: new Map(), spacing: new Map(), coarseSpacing: new Map(), coarseFontSize: new Map(), radius: new Map(), fontSize: new Map(), screens: {}, containers: new Map(), keyframes: new Map(), animation: new Map(), fontFamily: new Map(), fonts: new Map() };
  mergeTheme(th, text, options, []);
  for (const [name, a] of th.animation) {
    if (!th.keyframes.has(a.name)) throw new ThemeError(`animation.${name}: keyframes '${a.name}' are not defined in the theme's keyframes`);
  }
  return th;
}

function mergeTheme(th: Theme, text: string, options: ParseThemeOptions, chain: string[]): void {
  const platform = options.platform ?? "web";
  const file = options.file;
  const root = options.root;
  const readAsset = options.readAsset;
  const parsed = parseDefaultExport(text);
  const v = parsed.value;
  const imports = parsed.imports;
  if (!(v instanceof TObject)) throw new ThemeError("the default export must be an object literal");
  const parents = v.get("extends");
  if (parents !== undefined) {
    if (!(parents instanceof TArray)) throw new ThemeError("extends must be an array of package presets");
    for (const spec of parents.items) {
      if (typeof spec !== "string" || !/^(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+(?:\/[a-z0-9_-]+)+$/.test(spec) || !root)
        throw new ThemeError("extends expects a package preset such as @lapisui/kit/theme and an application root");
      const usePosix = options.readText !== undefined;
      const hit = options.resolveText ? options.resolveText(spec, file ?? (usePosix ? posixJoin(root, "_") : path.join(root, "_")))
        : resolveTextResource(spec, file ? (usePosix ? posixDirname(file) : path.dirname(file)) : root, options.readText ?? sysText, ["import"]);
      if (!hit) throw new ThemeError("missing theme preset " + spec);
      if (chain.includes(hit.path)) throw new ThemeError("cyclic theme preset " + spec);
      mergeTheme(th, hit.text, { ...options, file: hit.path }, [...chain, hit.path]);
    }
  }
  for (const [k, x] of v.entries()) {
    if (k === "extends") continue;
    if (k === "springs") {
      if (!(x instanceof TObject)) throw new ThemeError("springs must be an object");
      for (const [name, spring] of x.entries()) {
        if (!(spring instanceof TObject) || !/^[a-z][a-z0-9-]*$/.test(name)) throw new ThemeError("invalid spring " + name);
        const duration = spring.get("visualDuration"), bounce = spring.get("bounce");
        const k = spring.get("stiffness"), d = spring.get("damping"), m = spring.get("mass");
        const count = spring.entries().length;
        if (count === 2 && typeof duration === "number" && duration > 0 && typeof bounce === "number" && bounce >= 0 && bounce <= 0.95)
          th.springs.set(name, [duration, bounce]);
        else if (count === 3 && typeof k === "number" && k > 0 && typeof m === "number" && m > 0 && typeof d === "number" && d > 0) {
          // Inverse of ui/motion_params.rs spring_param (duration in milliseconds).
          const zeta = d / (2 * Math.sqrt(k * m));
          if (zeta < 0.05 || zeta > 1) throw new ThemeError("spring damping ratio outside 0.05..1");
          th.springs.set(name, [2000 * Math.PI / (1.2 * Math.sqrt(k / m)), 1 - zeta]);
        } else throw new ThemeError("invalid spring " + name);
      }
    } else if (k === "radius" && typeof x === "number") {
      if (x < 0) throw new ThemeError("radius must be nonnegative");
      for (const [name, scale] of Object.entries({ xs: 0.125, sm: 0.25, md: 0.75, lg: 1, xl: 1.5, "2xl": 2 }))
        th.radius.set(name, x * (scale as number));
      th.radius.set("full", 9999);
    } else if (k === "colors") {
      if (x instanceof TImport && imports.get(x.name) === "@lapisui/core/compiler-contracts#semanticColors") {
        addSemanticColors(th.colors);
        continue;
      }
      if (!(x instanceof TObject)) throw new ThemeError("colors must be an object");
      for (const [name, c] of x.entries()) addColor(th, name, select(c, platform), platform);
    } else if (k === "spacing" || k === "radius") {
      if (!(x instanceof TObject)) throw new ThemeError(`${k} must be an object`);
      const target = k === "spacing" ? th.spacing : th.radius;
      for (const [name, raw] of x.entries()) {
        const n = select(raw, platform);
        if (n === undefined) continue;
        target.set(k === "radius" && name === "DEFAULT" ? "" : name, lengthValue(n, k + "." + name));
        const coarse = coarseValue(raw, platform);
        if (k === "radius") {
          if (coarse !== undefined) throw new ThemeError(`radius.${name}: web-coarse is for spacing and fontSize`);
        } else if (coarse === undefined) th.coarseSpacing.delete(name);
        else th.coarseSpacing.set(name, lengthValue(coarse, k + "." + name));
      }
    } else if (k === "fontSize") {
      if (!(x instanceof TObject)) throw new ThemeError("fontSize must be an object");
      for (const [name, raw] of x.entries()) {
        const n = select(raw, platform);
        if (n === undefined) continue;
        th.fontSize.set(name, fontScale(n, name));
        const coarse = coarseValue(raw, platform);
        if (coarse === undefined) th.coarseFontSize.delete(name);
        else th.coarseFontSize.set(name, fontScale(coarse, name));
      }
    } else if (k === "fontFamily") {
      // font stacks (Web only): a string as is, or a string array (names with spaces quoted), giving font-<name>
      if (!(x instanceof TObject)) throw new ThemeError("fontFamily must be an object");
      for (const [name, f] of x.entries()) {
        let list: string[] | undefined;
        if (typeof f === "string") list = [f];
        else if (f instanceof TArray && f.items.length > 0) {
          const strings: string[] = [];
          for (const i of f.items) if (typeof i === "string") strings.push(i);
          if (strings.length === f.items.length) list = strings;
        }
        if (list === undefined || list.some((i) => i.trim() === "" || /[;{}]/.test(i))) throw new ThemeError(`fontFamily.${name} must be a font stack string or a non-empty array of strings`);
        if (!/^[a-z][\w-]*$/.test(name)) throw new ThemeError(`fontFamily.${name}: not a usable class name`);
        th.fontFamily.set(name, typeof f === "string" ? f : list.map((i) => (/\s/.test(i) && !/^["']/.test(i) ? JSON.stringify(i) : i)).join(", "));
      }
    } else if (k === "fonts") {
      // bundled fonts: name to one font import or a list
      if (!(x instanceof TObject)) throw new ThemeError("fonts must be an object");
      for (const [name, f] of x.entries()) {
        if (!/^[a-z][\w-]*$/.test(name)) throw new ThemeError(`fonts.${name}: not a usable class name`);
        const list = f instanceof TArray ? f.items : [f];
        const refs: TImport[] = [];
        for (const ref of list) if (ref instanceof TImport) refs.push(ref);
        if (list.length === 0 || refs.length !== list.length) throw new ThemeError(`fonts.${name} must be a font import or an array of font imports (import inter from "./Inter.ttf")`);
        th.fonts.set(name, refs.map((ref) => fontAsset(ref, imports, file, root, readAsset, `fonts.${name}`)));
      }
      if (th.fonts.size > 62) throw new ThemeError("fonts: at most 62 font families (with sans and mono: 64)");
    } else if (k === "screens") {
      if (!(x instanceof TObject)) throw new ThemeError("screens must be an object");
      for (const [name, raw] of x.entries()) {
        const n = select(raw, platform);
        if (n === undefined) continue;
        if (!SCREEN_NAMES.includes(name)) throw new ThemeError(`screens.${name}: only sm, md, lg, xl, 2xl`);
        if (typeof n !== "number") throw new ThemeError(`screens.${name} must be a number (px)`);
        th.screens[name] = n;
      }
    } else if (k === "containers") {
      // compile-time constants (the Web compiles them to @container conditions, native puts them in the style table header); a Provider cannot override them at run time
      if (!(x instanceof TObject)) throw new ThemeError("containers must be an object");
      for (const [name, raw] of x.entries()) {
        const n = select(raw, platform);
        if (n === undefined) continue;
        if (!/^[A-Za-z0-9][\w-]*$/.test(name) || name === "container" || name.startsWith("max-")) throw new ThemeError(`containers.${name}: not a usable variant name`);
        if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new ThemeError(`containers.${name} must be a non-negative number (px)`);
        th.containers.set(name, n);
      }
      const all = new Set<string>(CONTAINER_NAMES);
      for (const name of th.containers.keys()) all.add(name);
      if (all.size > 31) throw new ThemeError("containers: at most 31 container sizes (including the defaults)");
    } else if (k === "keyframes" || k === "animation") {
      if (!(x instanceof TObject)) throw new ThemeError(`${k} must be an object`);
      for (const [name, d] of x.entries()) {
        try {
          if (k === "keyframes") th.keyframes.set(name, normalizeKeyframes(toLiteral(d), true));
          else th.animation.set(name, parseAnimationShorthand(toLiteral(d)));
        } catch (e) {
          if (e instanceof MotionError) throw new ThemeError(`${k}.${name}: ${e.message}`);
          throw e;
        }
      }
    } else throw new ThemeError(`unknown theme key '${k}' (extends, colors, spacing, radius, springs, fontSize, fontFamily, fonts, screens, containers, keyframes, animation)`);
  }
}

/** A font import of the theme to its asset description (describeAsset in assets.ts: VFS path, hash, metadata of each face) */
function fontAsset(ref: TImport, imports: Map<string, string>, file: string | undefined, root: string | undefined, readAsset: AssetReader | undefined, what: string): AssetDescriptor {
  const name = ref.name;
  const spec = imports.get(name);
  if (spec === undefined) throw new ThemeError(`${what}: '${name}' is not imported (import ${name} from "./fonts/….ttf")`);
  if (assetKind(spec) !== "font") throw new ThemeError(`${what}: '${name}' imports ${JSON.stringify(spec)}, not a font (.ttf .otf .ttc .woff2 .woff)`);
  if (file === undefined) throw new ThemeError(`${what}: font imports need the theme file's path`);
  if (readAsset !== undefined) {
    if (!spec.startsWith(".")) throw new ThemeError(`${what}: cannot resolve ${JSON.stringify(spec)} (only relative font imports are read through the project)`);
    const found = posixResolve(posixDirname(file), spec);
    try {
      return describeFontAsset(found, readAsset);
    } catch (e) {
      if (e instanceof AssetError) throw new ThemeError(`${what}: ${e.message}`);
      throw e;
    }
  }
  const target = resolveAssetSpecifier(spec, file);
  if (target === undefined) throw new ThemeError(`${what}: cannot resolve ${JSON.stringify(spec)}`);
  try {
    return describeAsset(target, "font", root ?? packageDirOf(path.dirname(file)) ?? path.dirname(file));
  } catch (e) {
    if (e instanceof AssetError) throw new ThemeError(`${what}: ${e.message}`);
    throw e;
  }
}

function addColor(th: Theme, name: string, c: TValue | undefined, platform: Platform): void {
  if (c === undefined) return;
  if (typeof c === "string") {
    th.colors.set(name, { light: parseColor(c, name) });
    return;
  }
  if (!(c instanceof TObject)) throw new ThemeError(`colors.${name} must be a color string or an object`);
  const entries = c.entries();
  if (entries.length > 0 && entries.every(([k]) => k === "light" || k === "dark")) {
    th.colors.set(name, semantic(c, name, platform));
    return;
  }
  for (const [shade, raw] of entries) {
    const v = select(raw, platform);
    if (v === undefined) continue;
    const full = shade === "DEFAULT" ? name : `${name}-${shade}`;
    if (typeof v === "string") th.colors.set(full, { light: parseColor(v, full) });
    else if (v instanceof TObject) th.colors.set(full, semantic(v, full, platform));
    else throw new ThemeError(`colors.${full} must be a color string or { light, dark }`);
  }
}

function semantic(c: TObject, name: string, platform: Platform): ThemeColor {
  const l = select(c.get("light"), platform);
  const d = select(c.get("dark"), platform);
  if (typeof l !== "string") throw new ThemeError(`colors.${name}.light must be a color string`);
  if (d !== undefined && typeof d !== "string") throw new ThemeError(`colors.${name}.dark must be a color string`);
  return d === undefined ? { light: parseColor(l, name) } : { light: parseColor(l, name), dark: parseColor(d, name) };
}

const clamp8 = (x: number): number => Math.max(0, Math.min(255, Math.round(x)));
const rgba = (r: number, g: number, b: number, a: number): number => ((clamp8(r) << 24) >>> 0) + (clamp8(g) << 16) + (clamp8(b) << 8) + clamp8(a * 255);

/** Color string to 0xRRGGBBAA. */
export function parseColor(s: string, what = "color"): number {
  const t = s.trim();
  const hex = /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(t);
  if (hex !== null) {
    let h = hex[1]!;
    if (h.length <= 4) {
      let doubled = "";
      for (let k = 0; k < h.length; k++) doubled += h.charAt(k) + h.charAt(k);
      h = doubled;
    }
    if (h.length === 6) h += "ff";
    return parseInt(h, 16) >>> 0;
  }
  const m = /^(rgb|hsl)a?\((.*)\)$/.exec(t);
  if (m !== null) {
    const parts = m[2]!.replace(/\s*\/\s*/, " / ").split(/[\s,]+/).filter((x) => x !== "");
    let alpha = 1;
    const slash = parts.indexOf("/");
    const nums = slash >= 0 ? parts.slice(0, slash) : parts.length === 4 ? parts.slice(0, 3) : parts;
    const a = slash >= 0 ? parts[slash + 1] : parts.length === 4 ? parts[3] : undefined;
    if (a !== undefined) alpha = a.endsWith("%") ? Number(a.slice(0, -1)) / 100 : Number(a);
    if (nums.length === 3 && !Number.isNaN(alpha)) {
      const v = nums.map((x) => Number(x.replace(/%$/, "").replace(/deg$/, "")));
      if (v.every((x) => !Number.isNaN(x))) {
        // rgb(): a percentage channel is a fraction of 255 (CSS Color 4); hsl() saturation / lightness are percentages either way.
        const ch = (k: number): number => (nums[k]!.endsWith("%") ? (v[k]! * 255) / 100 : v[k]!);
        if (m[1] === "rgb") return rgba(ch(0), ch(1), ch(2), alpha);
        const [r, g, b] = hslToRgb(v[0]!, v[1]! / 100, v[2]! / 100);
        return rgba(r, g, b, alpha);
      }
    }
  }
  throw new ThemeError(`${what}: cannot parse color "${s}" (#rrggbb, rgb(r g b), hsl(h s% l%))`);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number): number => {
    const k = (((n + h / 30) % 12) + 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

// ───────── Literal parsing (objects / arrays / strings / numbers only) ─────────

function parseDefaultExport(text: string): { value: TValue; imports: Map<string, string> } {
  let i = 0;
  /** imported name to specifier */
  const imports = new Map<string, string>();
  const line = (): number => text.slice(0, i).split("\n").length;
  const fail: (msg: string) => never = (msg) => {
    throw new ThemeError(`line ${line()}: ${msg}`);
  };
  /** text[i] ("" past the end) */
  const ch = (): string => text.charAt(i);
  const ws = (): void => {
    for (;;) {
      while (i < text.length && /\s/.test(ch())) i++;
      if (text.startsWith("//", i)) {
        while (i < text.length && ch() !== "\n") i++;
      } else if (text.startsWith("/*", i)) {
        const e = text.indexOf("*/", i + 2);
        i = e < 0 ? text.length : e + 2;
      } else return;
    }
  };
  const ident = (): string => {
    const m = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
    if (m === null) return "";
    i += m[0].length;
    return m[0];
  };
  const str = (): string => {
    const q = ch();
    let out = "";
    i++;
    while (i < text.length && ch() !== q) {
      if (ch() === "\\") {
        i++;
        const c = ch();
        out += c === "n" ? "\n" : c === "t" ? "\t" : c;
      } else out += ch();
      i++;
    }
    if (ch() !== q) fail("unterminated string");
    i++;
    return out;
  };
  const num = (): number => {
    const m = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(text.slice(i));
    if (m === null) return fail("expected a number");
    i += m[0].length;
    return Number(m[0]);
  };
  const value = (): TValue => {
    ws();
    const c = ch();
    if (c === "{") {
      i++;
      const o = new TObject();
      for (;;) {
        ws();
        if (ch() === "}") {
          i++;
          return o;
        }
        let key: string;
        const k = ch();
        if (k === '"' || k === "'") key = str();
        else if (k !== "" && /[\d.]/.test(k)) key = String(num());
        else {
          key = ident();
          if (key === "") fail("expected a property name");
        }
        ws();
        if (ch() !== ":") fail(`expected ':' after '${key}'`);
        i++;
        o.set(key, value());
        ws();
        if (ch() === ",") i++;
        else if (ch() !== "}") fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      i++;
      const a = new TArray();
      for (;;) {
        ws();
        if (ch() === "]") {
          i++;
          return a;
        }
        a.items.push(value());
        ws();
        if (ch() === ",") i++;
        else if (ch() !== "]") fail("expected ',' or ']'");
      }
    }
    if (c === '"' || c === "'") return str();
    // identifier: a name imported at the top of the file (fonts reference fonts this way)
    if (c !== "" && /[A-Za-z_$]/.test(c)) {
      const at = i;
      const name = ident();
      if (!imports.has(name)) {
        i = at;
        fail(`'${name}' is not a literal or an imported name`);
      }
      return new TImport(name);
    }
    if (c === "`") {
      const e = text.indexOf("`", i + 1);
      const s = text.slice(i + 1, e);
      if (e < 0 || s.includes("${")) fail("template literals with substitutions are not supported");
      i = e + 1;
      return s;
    }
    return num();
  };
  // import statements: `import name from "specifier"` records the name (fonts reference fonts); other imports (import type …) are skipped. Then find export default
  for (;;) {
    ws();
    if (i >= text.length) fail("no `export default { … }`");
    const start = i;
    const w = ident();
    if (w === "import") {
      // an import ends at the quote that closes its specifier; the `;` after it is optional
      const statement = /[^;"']*(["'])[^"'\n]*\1[ \t]*;?/y;
      statement.lastIndex = i;
      const end = statement.test(text) ? statement.lastIndex : text.length;
      const m = /^\s+([A-Za-z_$][\w$]*)\s+from\s*(["'])([^"']+)\2\s*;?\s*$/.exec(text.slice(i, end));
      if (m !== null && m[1] !== "type") imports.set(m[1]!, m[3]!);
      else if (/^\s*\{\s*semanticColors\s*\}\s*from\s*(["'])@lapisui\/core\/compiler-contracts\1\s*;?\s*$/.test(text.slice(i, end)))
        imports.set("semanticColors", "@lapisui/core/compiler-contracts#semanticColors");
      i = end;
      continue;
    }
    if (w === "export") {
      ws();
      if (ident() !== "default") fail("only `export default { … }` is supported");
      const v = value();
      ws();
      // satisfies T / as const
      for (;;) {
        const save = i;
        const kw = ident();
        if (kw === "satisfies" || kw === "as") {
          ws();
          ident();
          ws();
          continue;
        }
        i = save;
        break;
      }
      ws();
      if (ch() === ";") i++;
      ws();
      if (i < text.length) fail("only one `export default { … }` statement is supported after the imports");
      return { value: v, imports };
    }
    i = start;
    fail("expected `import …` or `export default { … }`");
  }
}

/** Nearest directory with package.json at or above the entry (its own directory included); undefined if none. */
export function packageDirOf(entry: string, read?: TextReader, stop?: string): string | undefined {
  if (read !== undefined) {
    let dir = posixDirname(posixNormalize(entry));
    const boundary = stop === undefined ? undefined : posixNormalize(stop);
    for (;;) {
      if (read(posixJoin(dir, "package.json")) !== undefined) return dir;
      if (boundary !== undefined && (dir === boundary || !isPathUnderDir(boundary, dir))) return undefined;
      const up = posixDirname(dir);
      if (up === dir) return undefined;
      dir = up;
    }
  }
  const at = path.resolve(entry);
  let dir = sys.statSync(at, { throwIfNoEntry: false })?.isDirectory() === true ? at : path.dirname(at);
  for (;;) {
    if (sysText(path.join(dir, "package.json")) !== undefined) return dir;
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** Reads a text file; `undefined` when it does not exist. */
export type TextReader = (file: string) => string | undefined;

const sysText: TextReader = (file) => (sys.statSync(file, { throwIfNoEntry: false })?.isFile() ? sys.readFileSync(file, "utf8") : undefined);

/** Arguments for finding the theme file (resolveThemeFile / loadTheme) */
export interface ThemeLookup {
  platform?: Platform | undefined;
  /** entry file (or directory) */
  entry: string;
  /** boundary of the upward search when there is no package.json */
  root: string;
  /** explicit theme file (relative to base); false: no theme */
  theme?: string | false | undefined;
  /** directory theme is relative to (default: current directory) */
  base?: string | undefined;
  /**
   * Every file the lookup touches (existence probes, package.json, the theme) is read through this instead of the host's
   * file system, so a macro's reads are recorded as inputs of the build (`MacroProject.readText`). With it, `entry` is a
   * file path (write a directory as `<dir>/_`).
   */
  readText?: TextReader | undefined;
  resolveText?: ResourceReader["resolveText"];
  /** Font bytes through the project (`MacroProject.readAsset`): see ParseThemeOptions.readAsset. */
  readAsset?: AssetReader | undefined;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Theme lookup rules shared by the macro (lith-macro.ts) and the Vite plugin (vite.ts):
 *   1. Explicit: theme is a string (CLI --theme relative to base = current directory; Vite's theme option relative to root; macro option options.theme relative to package.json);
 *      `false` means no theme. A missing file is an error, with no fallback search.
 *   2. "lith": { "theme": "./kit/lith.theme.ts" } in the nearest package.json above the entry (relative to that package.json); a missing file is an error.
 *   3. Else search upward from the entry directory for lith.theme.ts, bounded by the directory of the nearest package.json (the host's root without one).
 * entry: entry file (or directory).
 */
export function resolveThemeFile(lookup: ThemeLookup): string | undefined {
  const entry = lookup.entry;
  const theme = lookup.theme;
  const read = lookup.readText;
  const base = lookup.base ?? (read !== undefined ? lookup.root : sys.cwd());
  if (theme === false) return undefined;
  const text = read ?? sysText;
  const resolvePath = (a: string, b?: string): string =>
    read !== undefined ? (b === undefined ? posixNormalize(a) : posixResolve(a, b)) : (b === undefined ? path.resolve(a) : path.resolve(a, b));
  const joinPath = (...parts: string[]): string => (read !== undefined ? posixJoin(...parts) : path.join(...parts));
  if (typeof theme === "string") return existingTheme(resolvePath(base, theme), `the theme option '${theme}'`, text);
  const pkgDir = packageDirOf(entry, read, read !== undefined ? lookup.root : undefined);
  if (pkgDir !== undefined) {
    const pkgFile = joinPath(pkgDir, "package.json");
    let declared: unknown;
    try {
      const pkg = JSON.parse(text(pkgFile) ?? "null") as { lith?: { theme?: unknown } | null } | null;
      declared = pkg?.lith?.theme;
    } catch (error) {
      throw new ThemeError(`${pkgFile}: ${messageOf(error)}`);
    }
    if (declared !== undefined) {
      if (typeof declared !== "string") throw new ThemeError(`${pkgFile}: lith.theme must be a file path`);
      return existingTheme(resolvePath(pkgDir, declared), `package.json lith.theme '${declared}' (${pkgFile})`, text);
    }
  }
  const at = resolvePath(entry);
  const entryFile = read === undefined && sys.statSync(at, { throwIfNoEntry: false })?.isDirectory() === true ? path.join(at, "_") : at;
  return findThemeFile(entryFile, pkgDir ?? lookup.root, read);
}

/** Result of loadTheme: both undefined without a theme */
export interface LoadedTheme {
  theme: Theme | undefined;
  themeFile: string | undefined;
}

/**
 * Theme of the native frontend (shared by the macro in lith.ts and bundling in plugin.ts): finds the file as resolveThemeFile does and parses it with parseTheme (font imports relative to the theme file, VFS paths relative
 * to root). Error messages get the theme file path in front. { theme, themeFile }; both undefined without a theme.
 */
export function loadTheme(lookup: ThemeLookup): LoadedTheme {
  const themeFile = resolveThemeFile(lookup);
  if (themeFile === undefined) return { theme: undefined, themeFile };
  try {
    const source = (lookup.readText ?? sysText)(themeFile);
    if (source === undefined) throw new ThemeError(`theme file ${themeFile} does not exist`);
    return { theme: parseTheme(source, { platform: lookup.platform, file: themeFile, root: lookup.root, readText: lookup.readText, resolveText: lookup.resolveText, readAsset: lookup.readAsset }), themeFile };
  } catch (error) {
    if (!(error instanceof ThemeError)) throw error;
    const label = lookup.readText !== undefined ? posixRelative(lookup.root, themeFile) : path.relative(sys.cwd(), themeFile);
    throw new ThemeError(`${label}: ${error.message}`);
  }
}

function existingTheme(file: string, what: string, read: TextReader): string {
  if (read(file) === undefined) throw new ThemeError(`${what}: theme file ${file} does not exist`);
  return file;
}

/** Theme file: searches upward from the entry directory for lith.theme.ts up to root (the project root). */
export function findThemeFile(entry: string, root: string, read?: TextReader): string | undefined {
  if (read !== undefined) {
    let dir = posixDirname(posixNormalize(entry));
    const stop = posixNormalize(root);
    for (;;) {
      const f = posixJoin(dir, "lith.theme.ts");
      if (read(f) !== undefined) return f;
      if (dir === stop || !isPathUnderDir(stop, dir)) return undefined;
      const up = posixDirname(dir);
      if (up === dir) return undefined;
      dir = up;
    }
  }
  let dir = path.dirname(path.resolve(entry));
  const stop = path.resolve(root);
  for (;;) {
    const f = path.join(dir, "lith.theme.ts");
    if (sysText(f) !== undefined) return f;
    if (dir === stop || !dir.startsWith(stop + path.sep)) return undefined;
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}
