// Collections: entries from the syntax macro are gathered here; natively finalize in lith-macro.ts writes them into a preset module, on the Web cssModule + webModule emit them.
import { cssModule, webAtoms } from "./css.js";
import { StyleRegistry, webFontFamily } from "./style.js";
import type { Scales } from "./style.js";
import { IconRegistry, lucideFile } from "./icons.js";
import * as sys from "#sys";
import { normalizeKeyframes } from "./motion.js";
import type { Keyframes, Literal } from "./motion.js";
import { CollectionError } from "./errors.js";
import { CSS_FORMAT } from "./fonts.js";
import type { AssetDescriptor } from "./assets.js";
import type { Theme } from "./theme.js";

/** The bundler's production flag (default of dev / release on the Web). */
function isProduction(): boolean {
  return sys.env("NODE_ENV") === "production";
}

// ───────── Collection entries (plain data from the macro, in order of appearance in the file) ─────────

/** Candidate words of class={expression} (words of all string literals in the program) */
export interface CandidatesContribution {
  kind: "candidates";
  words: string[];
}
/** Literal written in class */
export interface ClassContribution {
  kind: "class";
  literal: string;
}
/** styleOf("…"): collection constant name to StyleId */
export interface StyleContribution {
  kind: "style";
  name: string;
  literal: string;
}
/** Icon: <Icon name="…"> only registers; iconOf("…") also has a collection constant name */
export interface IconContribution {
  kind: "icon";
  name?: string;
  icon: string;
}
/** Keyframes: a theme name or a keyframes object (literal) to collection constant name */
export interface KeyframesContribution {
  kind: "keyframes";
  name: string;
  value: Literal;
}
/** Runtime feature */
export interface UseContribution {
  kind: "use";
  feature: "dynClass" | "dynIcons" | "styleTable" | "images";
}
/** Usage valid on one target only (with position): the other target reports an error */
export interface RequiresContribution {
  kind: "requires";
  target: "native" | "web";
  file: string;
  line: number;
  column: number;
  message: string;
}
/** Asset import: collection constant name to the asset description */
export interface AssetContribution {
  kind: "asset";
  name: string;
  asset: AssetDescriptor;
}
/** A collection entry (the macro's collections). */
export type Contribution =
  | CandidatesContribution
  | ClassContribution
  | StyleContribution
  | IconContribution
  | KeyframesContribution
  | UseContribution
  | RequiresContribution
  | AssetContribution;

/** Runtime feature switches */
export interface UsedFeatures {
  dynClass: boolean;
  images: boolean;
  styleTable: boolean;
  dynIcons: boolean;
}

export interface WebModuleOptions {
  /** runtime behavior for a class outside the table: dev only warns; when unset follows the bundler's production flag */
  dev?: boolean;
  /** CSS module imported first */
  css?: string;
}

/** Collection: gathers entries and emits per backend (result of createContext). */
export class TransformContext {
  readonly reg: StyleRegistry;
  readonly theme: Theme | undefined;
  readonly iconReg: IconRegistry;
  /** candidates of class={expression}: all string literals of the program */
  readonly cands: Set<string> = new Set();
  /** literal written in class to compile-time StyleId: natively registered at startup in the cache of joined strings, hit directly at run time */
  readonly literals: Map<string, number> = new Map();
  readonly used: UsedFeatures = { dynClass: false, images: false, styleTable: false, dynIcons: false };
  /** collection constants: name (S_… / I_… / K_… by content, chosen by the transform) to number */
  readonly constants: Map<string, number> = new Map();
  /** resource handles: collection constant name A_… to asset description (describeAsset in assets.ts) */
  readonly assets: Map<string, AssetDescriptor> = new Map();
  /** entries usable on one target only (requires): the emitter reports an error on the other target */
  readonly requirements: RequiresContribution[] = [];

  constructor(theme: Theme | undefined, packageDir: string) {
    this.reg = new StyleRegistry(theme);
    this.theme = theme;
    this.iconReg = new IconRegistry(lucideFile(packageDir));
  }

  private define(name: string, value: number): void {
    const have = this.constants.get(name);
    if (have !== undefined && have !== value) throw new CollectionError(`lapis collections: constant ${name} names two different values (hash collision)`);
    this.constants.set(name, value);
  }
  /** collection constants: named exports (the macro emits `import * as c from "<collection>"; c.S_…`; the native frontend does not support an `export default` expression, TSS8001; Vite users' types are in client.d.ts) */
  private exportsOf(): string[] {
    if (this.constants.size === 0) return [];
    const parts: string[] = [];
    for (const [name, value] of this.constants) parts.push(`${name} = ${value}`);
    return [`export const ${parts.join(", ")};`];
  }
  private check(): void {
    const bad = this.requirements.find((r) => r.target !== "web");
    if (bad !== undefined) throw new CollectionError(`${bad.file}:${bad.line}:${bad.column}: ${bad.message}`);
  }

  /**
   * Merges one file's entries (the transform's collections). Order is registration order (numbers are assigned from it). Entries:
   * candidates { words } · class { literal } · style { name, literal } · icon { icon, name? } · keyframes { name, value } ·
   * use { feature } · requires { target, file, line, column, message } · asset { name, asset }.
   */
  add(contributions: readonly Contribution[]): void {
    for (const c of contributions) {
      switch (c.kind) {
        case "candidates":
          for (const w of c.words) this.cands.add(w);
          break;
        case "class":
          this.styleOf(c.literal);
          break;
        case "style":
          this.define(c.name, this.styleOf(c.literal));
          break;
        case "icon": {
          const id = this.iconOf(c.icon);
          if (c.name !== undefined && c.name !== "") this.define(c.name, id);
          break;
        }
        case "keyframes": {
          const value = c.value;
          const frames: Keyframes | undefined = typeof value === "string" ? this.reg.scales.keyframes.get(value) : normalizeKeyframes(value);
          if (frames === undefined) throw new CollectionError(`lapis collections: no keyframes named '${String(value)}' in the theme`);
          this.define(c.name, this.reg.keyframesIndex(frames));
          break;
        }
        case "use":
          switch (c.feature) {
            case "dynClass":
              this.used.dynClass = true;
              break;
            case "dynIcons":
              this.used.dynIcons = true;
              break;
            case "styleTable":
              this.used.styleTable = true;
              break;
            case "images":
              this.used.images = true;
              break;
          }
          break;
        case "requires":
          this.requirements.push(c);
          break;
        case "asset": {
          const have = this.assets.get(c.name);
          if (have !== undefined && have.path !== c.asset.path) throw new CollectionError(`lapis collections: asset constant ${c.name} names two different paths (hash collision)`);
          if (have !== undefined && have.source !== c.asset.source) throw new CollectionError(`lapis collections: two files have the same locator ${c.asset.path}`);
          if (have === undefined) this.assets.set(c.name, c.asset);
          break;
        }
        default:
          throw new CollectionError(`lapis collections: unknown contribution kind '${(c as { kind: string }).kind}'`);
      }
    }
  }

  /** One atomic CSS file for the whole program: one class per (variant, property, value). */
  cssModule(): string {
    this.check();
    return cssModule(this);
  }

  /**
   * Class table module of the Web (imported once before the entry): every class in the program to its atoms and conflict keys; at run time the later write of a key wins.
   * A class outside the table (same on both targets): dev warns once and ignores it, release throws. When dev is unset it follows the bundler's production flag:
   * release with `NODE_ENV=production` (set by Vite build and esbuild/webpack production), else dev.
   */
  webModule(runtime: string = "@lapisui/core/compiler-runtime", options?: WebModuleOptions): string {
    const dev = options?.dev ?? !isProduction();
    const css = options?.css;
    this.check();
    const { table, easing } = webAtoms(this);
    const web = webAssets(this.assets);
    const fonts = webFonts(this.reg.scales, web.url);
    const lines: string[] = [];
    if (css !== undefined && css !== "") lines.push(`import ${JSON.stringify(css)};`);
    lines.push(`import { registerWebClasses${fonts !== undefined ? ", registerWebFonts" : ""} } from ${JSON.stringify(runtime)};`);
    for (const line of web.imports) lines.push(line);
    const modes = Object.keys(easing).length ? ", " + JSON.stringify(easing) : "";
    lines.push(`registerWebClasses(${JSON.stringify(table)}, ${dev}${modes});`);
    if (fonts !== undefined) lines.push(fonts);
    for (const line of this.exportsOf()) lines.push(line);
    for (const line of web.consts) lines.push(line);
    return lines.join("\n") + "\n";
  }

  /** A class literal of the program (JSX `class`, `styleOf`): its StyleId; conflicts inside the literal are errors. */
  styleOf(literal: string): number {
    const id = this.reg.styleOf(literal);
    this.reg.checkLiteral(literal);
    if (literal.trim() !== "") this.literals.set(literal, id);
    return id;
  }
  iconOf(literal: string): number {
    return this.iconReg.idOf(literal);
  }
}

/** Collection: entries from the syntax macro are gathered here; natively finalize in lith-macro.ts writes them into a preset module, on the Web cssModule + webModule emit them. */
export function createContext(theme?: Theme, packageDir: string = ""): TransformContext {
  return new TransformContext(theme, packageDir);
}

function sorted(assets: Map<string, AssetDescriptor>): [string, AssetDescriptor][] {
  return [...assets].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
type UrlOf = (path: string, source: string) => string;

/** One face registered at run time */
export interface FamilyFace {
  path: string;
  index: number;
  weight: [number, number];
  style: string;
  stretch: [number, number];
}
/** One family registered at run time */
export interface Family {
  id: number;
  mono: boolean;
  faces: FamilyFace[];
}

/** Theme font families to the runtime registration (parse_families in crates/lapis/src/font_assets): [{ id, mono, faces: [{ path, index, weight:
 *  [min, max], style, stretch: [min, max] }] }], one entry per face of each font file (a TTC gives one per face), in the order written in the theme */
export function fontFamilies(scales: Scales): Family[] {
  const out: Family[] = [];
  for (const entry of scales.fonts.values()) {
    const faces: FamilyFace[] = [];
    for (const a of entry.assets) {
      for (const f of a.faces ?? []) faces.push({ path: a.path, index: f.index, weight: [f.weight, f.weightMax], style: f.style, stretch: [f.stretch, f.stretchMax] });
    }
    out.push({ id: entry.id, mono: entry.mono, faces });
  }
  return out;
}

/** Web @font-face: registerWebFonts([{ family, src, format, weight, style, stretch }], global default font stack). src is the font URL from Vite
 *  (`?url` import of the source file); TTC cannot be used on the Web (browsers do not accept collections) and is skipped. With a theme sans it is also the page default.
 *  undefined without theme fonts */
function webFonts(scales: Scales, url: UrlOf): string | undefined {
  if (scales.fonts.size === 0) return undefined;
  const faces: string[] = [];
  for (const [name, entry] of scales.fonts) {
    for (const a of entry.assets) {
      if (a.format === "collection") continue;
      const f = (a.faces ?? [])[0]!;
      faces.push(`{ family: ${JSON.stringify(webFontFamily(name))}, src: ${url(a.path, a.source)}, format: ${JSON.stringify(CSS_FORMAT[a.format ?? ""])}, weight: ${JSON.stringify(f.weight === f.weightMax ? `${f.weight}` : `${f.weight} ${f.weightMax}`)}, style: ${JSON.stringify(f.style)}, stretch: ${JSON.stringify(f.stretch === f.stretchMax ? `${f.stretch}%` : `${f.stretch}% ${f.stretchMax}%`)} }`);
    }
  }
  const root = scales.fonts.has("sans") ? JSON.stringify(scales.fontFamily.get("sans")) : '""';
  return `registerWebFonts([${faces.join(", ")}], ${root});`;
}

/** Expose the URL directly so fetch and Image share an ordinary string. */
function webAssets(assets: Map<string, AssetDescriptor>): { imports: string[]; consts: string[]; url: UrlOf } {
  const imports: string[] = [];
  const ids = new Map<string, string>();
  const url = (_p: string, source: string): string => {
    let id = ids.get(source);
    if (id === undefined) {
      id = `__lapis_asset${ids.size}`;
      ids.set(source, id);
      imports.push(`import ${id} from ${JSON.stringify(source.split("\\").join("/") + "?url")};`);
    }
    return id;
  };
  const consts = sorted(assets).map(([name, a]) => `export const ${name} = ${url(a.path, a.source)};`);
  return { imports, consts, url };
}

/** Outlines of lith-mono (base64 generated by tools/lapis/gen-ui-font.mjs --mono, with comment lines and newlines removed) */
let lithMono: string | undefined;
export function lithMonoData(packageDir: string): string {
  if (lithMono === undefined) {
    lithMono = sys.readFileSync(sys.packageDataFile("lith-mono.txt", packageDir), "utf8")
      .split("\n").filter((line) => !line.startsWith("#")).join("");
  }
  return lithMono;
}
