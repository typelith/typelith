// Compile-time metadata for Vite URL imports and theme fonts. Native imports are
// handled directly by the compiler. Locators distinguish packages and check casing.
import * as sys from "#sys";
import * as path from "#sys/path";
import { posixBasename, posixExtname } from "#logical-path";
import { fontFormat, fontInfo, FontError } from "./fonts.js";
import type { AssetDescriptor, AssetKind, AssetVariant } from "./asset-types.js";
export type { AssetDescriptor, AssetKind, AssetVariant } from "./asset-types.js";

export { fontFormat };

/** Error of an asset import (the macro turns it into `file:line:column: message`). */
export class AssetError extends Error {}

/** Reads a project file from a native macro (`MacroProject.readAsset`): bytes and the `asset://` URI embedded by the linker; undefined if the file does not exist. */
export type AssetReader = (file: string) => { readonly uri: string; readonly bytes: Uint8Array } | undefined;

/** Kind to extensions (recognized in this order) */
const KINDS: readonly [AssetKind, readonly string[]][] = [
  ["image", [".png", ".jpg", ".jpeg", ".webp", ".gif"]],
  ["font", [".ttf", ".otf", ".ttc", ".woff2", ".woff"]],
  ["svg", [".svg"]],
  ["bytes", [".db", ".sqlite", ".bin", ".txt", ".wasm", ".mp3", ".wav", ".mp4", ".avif"]],
];
/** Variant scales (of the file naming convention). */
export const SCALES: readonly number[] = [1, 2, 3];
const beforeQuery = (spec: string): string => {
  const q = spec.indexOf("?");
  return q < 0 ? spec : spec.slice(0, q);
};

/** Kind of an asset import: `with { type: "bytes" }` first (any extension), else by extension; undefined if not an asset import. */
export function assetKind(spec: string, type?: string): AssetKind | undefined {
  if (type === "bytes") return "bytes";
  const ext = posixExtname(beforeQuery(spec)).toLowerCase();
  for (const [kind, exts] of KINDS) if (exts.includes(ext)) return kind;
  return undefined;
}

/** Cheap prefilter: can the text contain an asset import (the macro host uses it to decide whether to expand a file that does not mention lapis). */
export function mentionsAssets(text: string): boolean {
  return /\b(?:from|import)\s*["'][^"']+\.(png|jpe?g|webp|gif|ttf|otf|ttc|woff2?|svg|db|sqlite|bin|txt|wasm|mp3|wav|mp4|avif)["']|type\s*:\s*["']bytes["']/i.test(text);
}

// ---- Image metadata (header only) ----

/** One byte; reading past the end behaves like JS undefined in bit operations: 0 */
const at = (b: Uint8Array, i: number): number => (i >= 0 && i < b.length ? b[i]! : 0);
const u16be = (b: Uint8Array, i: number): number => (at(b, i) << 8) | at(b, i + 1);
const u32be = (b: Uint8Array, i: number): number => ((at(b, i) << 24) | (at(b, i + 1) << 16) | (at(b, i + 2) << 8) | at(b, i + 3)) >>> 0;
const u16le = (b: Uint8Array, i: number): number => at(b, i) | (at(b, i + 1) << 8);
const u24le = (b: Uint8Array, i: number): number => at(b, i) | (at(b, i + 1) << 8) | (at(b, i + 2) << 16);
const ascii = (b: Uint8Array, i: number, n: number): string => {
  const s = b.subarray(i, i + n);
  let out = "";
  for (let k = 0; k < s.length; k++) out += String.fromCharCode(s[k]!);
  return out;
};

/** Image format and pixel size */
export interface ImageInfo {
  format: string;
  width: number;
  height: number;
}

/** Format and pixel size of PNG / JPEG / GIF / WebP; undefined if unrecognized. */
export function imageInfo(b: Uint8Array): ImageInfo | undefined {
  if (b.length >= 24 && u32be(b, 0) === 0x89504e47 && u32be(b, 4) === 0x0d0a1a0a && ascii(b, 12, 4) === "IHDR") {
    return { format: "png", width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 <= b.length) {
      if (b[i] !== 0xff) return undefined;
      const m = at(b, i + 1);
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = u16be(b, i + 2);
      // SOF0-SOF15, except DHT (C4), JPG (C8), DAC (CC)
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { format: "jpeg", width: u16be(b, i + 7), height: u16be(b, i + 5) };
      if (m === 0xd9 || m === 0xda) return undefined;
      i += 2 + len;
    }
    return undefined;
  }
  if (b.length >= 10 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) return { format: "gif", width: u16le(b, 6), height: u16le(b, 8) };
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { format: "webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    if (chunk === "VP8L" && b[20] === 0x2f) {
      const b1 = at(b, 22);
      const b2 = at(b, 23);
      const b3 = at(b, 24);
      return { format: "webp", width: 1 + (((b1 & 0x3f) << 8) | at(b, 21)), height: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (chunk === "VP8X") return { format: "webp", width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  }
  return undefined;
}

// ---- Paths ----

/** Nearest directory with package.json from `dir` upward (dir included); undefined if none. */
export function packageDirOf(dir: string): string | undefined {
  for (let d = dir; ; d = path.dirname(d)) {
    if (sys.existsSync(path.join(d, "package.json"))) return d;
    if (path.dirname(d) === d) return undefined;
  }
}

const real = (p: string): string => {
  try {
    return sys.realpathNativeSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** The names of every level of `file` below `base` match those on disk (case differences are found on case-insensitive file systems too). */
function checkCase(base: string, file: string): void {
  const rel = path.relative(base, file);
  let dir = base;
  for (const part of rel.split(path.sep)) {
    let names: string[];
    try {
      names = sys.readdirSync(dir);
    } catch {
      return;
    }
    if (!names.includes(part)) {
      const disk = names.find((n) => n.toLowerCase() === part.toLowerCase());
      // a missing file is reported by the read step
      if (disk === undefined) return;
      throw new AssetError(`'${part}' is '${disk}' on disk: asset paths are case-sensitive (the resource pack is), fix the import`);
    }
    dir = path.join(dir, part);
  }
}

const isInside = (dir: string, parent: string): boolean => {
  const r = path.relative(parent, dir);
  return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
};

/**
 * In-package path of an asset file (its unique locator). `root`: the app package directory (macro root); a file under it (whose nearest package.json is that one) is
 * `/<path relative to root>`; a file of another package is `/~/<package name>/<path relative to it>`. In no package, or an unnamed package: error.
 */
export function locatorOf(file: string, root: string | undefined): string {
  const abs = path.resolve(file);
  const pkgDir = packageDirOf(path.dirname(abs));
  // case: compare each level written in the import with the disk (realpath would silently use the disk's case, and the same import would fail on case-sensitive systems)
  if (pkgDir !== undefined) checkCase(pkgDir, abs);
  const app = root === undefined ? undefined : real(root);
  const owner = pkgDir === undefined ? undefined : real(pkgDir);
  const posix = (p: string): string => p.split(path.sep).join("/");
  if (app !== undefined && (owner === undefined || owner === app || !isInside(owner, app))) {
    const rel = path.relative(app, real(abs));
    if (!rel.startsWith("..") && !path.isAbsolute(rel) && !rel.split(path.sep).includes("node_modules")) {
      return "/" + posix(rel);
    }
  }
  if (owner === undefined) throw new AssetError(`${abs} is outside the app package (${root ?? "unknown"}) and in no other package`);
  let name: unknown;
  try {
    name = (JSON.parse(sys.readFileSync(path.join(owner, "package.json"), "utf8")) as { name?: unknown }).name;
  } catch {
    /* below */
  }
  if (typeof name !== "string" || name === "") throw new AssetError(`the package of ${abs} (${owner}) has no "name": its assets go under /~/<name>/`);
  return `/~/${name}/${posix(path.relative(owner, real(abs)))}`;
}

/** Synchronous resolution of the host (resolve of the macro interface) */
export type Resolve = (spec: string, from: string) => string | undefined;

/** Asset specifier to file: relative / absolute paths join directly; package specifiers ask the host's resolve first, then walk up node_modules (package name plus subpath). */
export function resolveAssetSpecifier(spec: string, from: string, resolve?: Resolve): string | undefined {
  const clean = beforeQuery(spec);
  if (clean.startsWith(".") || clean.startsWith("/")) return path.resolve(path.dirname(from), clean);
  const hit = resolve !== undefined ? resolve(clean, from) : undefined;
  if (hit !== undefined && sys.existsSync(hit)) return hit;
  const parts = clean.split("/");
  const name = clean.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  const sub = clean.slice(name.length + 1);
  for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
    const pkg = path.join(dir, "node_modules", name);
    if (sys.existsSync(path.join(pkg, "package.json"))) return path.join(pkg, sub);
    if (path.dirname(dir) === dir) return undefined;
  }
}

// ---- Variants ----

/** Variant file name: hero.png to hero@2x.png / hero.dark.png / hero.dark@3x.png (1x light is itself). */
export function variantFile(file: string, scale: number, dark: boolean): string {
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  return stem + (dark ? ".dark" : "") + (scale === 1 ? "" : `@${scale}x`) + ext;
}

const hash = (bytes: Uint8Array): string => sys.sha256Hex(bytes).slice(0, 16);

/**
 * Full description of one asset import (collection entry). Reads the file: missing, unrecognized format or unreadable metadata are AssetError.
 * { kind, path, source, hash, size, width?, height?, variants? }; an image's variants include itself (1x light first), each { path, source,
 * scale, dark, hash, size, width, height }. Fonts also have { format, faces: [{ index, family, subfamily, weight, weightMax, style,
 * stretch, stretchMax }] } (fontInfo in fonts.ts; one entry per face for TTC). warnings: a variant size that is not scale × the 1x size, etc.
 */
export function describeAsset(file: string, kind: AssetKind, root: string | undefined, warnings: string[] = []): AssetDescriptor {
  let bytes: Uint8Array;
  try {
    const st = sys.statSync(file);
    if (st === undefined) throw new Error("missing");
    if (!st.isFile()) throw new AssetError(`${file} is not a file`);
    bytes = sys.readFileBytesSync(file);
  } catch (e) {
    if (e instanceof AssetError) throw e;
    throw new AssetError(`cannot find the asset ${file}`);
  }
  const locator = locatorOf(file, root);
  const base: AssetDescriptor = { kind, path: locator, source: path.resolve(file), hash: hash(bytes), size: bytes.length };
  if (kind === "font") {
    if (fontFormat(bytes) === undefined) throw new AssetError(`${path.basename(file)} is not a TrueType / OpenType / WOFF font`);
    try {
      const info = fontInfo(bytes);
      base.format = info.format;
      base.faces = info.faces;
      return base;
    } catch (e) {
      if (e instanceof FontError) throw new AssetError(`${path.basename(file)}: ${e.message}`);
      throw e;
    }
  }
  if (kind === "svg" && !/<svg[\s>]/.test(new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096))))) throw new AssetError(`${path.basename(file)} is not an SVG document`);
  if (kind !== "image") return base;
  const info = imageInfo(bytes);
  if (info === undefined) throw new AssetError(`${path.basename(file)} is not a PNG, JPEG, WebP or GIF image (or its header is damaged)`);
  if (info.width === 0 || info.height === 0) throw new AssetError(`${path.basename(file)} has no pixels (${info.width}×${info.height})`);
  const variants: AssetVariant[] = [];
  for (const dark of [false, true]) {
    for (const scale of SCALES) {
      const f = variantFile(path.resolve(file), scale, dark);
      if (scale === 1 && !dark) {
        variants.push({ path: locator, source: path.resolve(file), scale, dark, hash: base.hash, size: bytes.length, width: info.width, height: info.height });
        continue;
      }
      let vb: Uint8Array;
      try {
        vb = sys.readFileBytesSync(f);
      } catch {
        continue;
      }
      const vi = imageInfo(vb);
      if (vi === undefined) throw new AssetError(`the variant ${path.basename(f)} of ${path.basename(file)} is not a PNG, JPEG, WebP or GIF image`);
      const ew = info.width * scale;
      const eh = info.height * scale;
      if (Math.abs(vi.width - ew) > scale || Math.abs(vi.height - eh) > scale) {
        warnings.push(`the variant ${path.basename(f)} is ${vi.width}×${vi.height}, expected about ${ew}×${eh} (${scale} × ${info.width}×${info.height})`);
      }
      variants.push({ path: locatorOf(f, root), source: f, scale, dark, hash: hash(vb), size: vb.length, width: vi.width, height: vi.height });
    }
  }
  base.width = info.width;
  base.height = info.height;
  base.variants = variants;
  return base;
}

/**
 * Fonts in a native macro: reads bytes through the macro's project and registers them as embedded assets. The description's path is the `asset://` URI (the runtime reads bytes by it; the font registration's
 * face.path), source is the (virtual) path in the project. Unreadable or not a font is an AssetError.
 */
export function describeFontAsset(file: string, read: AssetReader): AssetDescriptor {
  const found = read(file);
  if (found === undefined) throw new AssetError(`cannot find the asset ${file}`);
  const bytes = found.bytes;
  const name = posixBasename(file);
  if (fontFormat(bytes) === undefined) throw new AssetError(`${name} is not a TrueType / OpenType / WOFF font`);
  try {
    const info = fontInfo(bytes);
    return { kind: "font", path: found.uri, source: file, hash: hash(bytes), size: bytes.length, format: info.format, faces: info.faces };
  } catch (e) {
    if (e instanceof FontError) throw new AssetError(`${name}: ${e.message}`);
    throw e;
  }
}

/** Name of a collection constant: 64-bit FNV-1a of the in-package path (same algorithm as S_… / I_… of the transform). */
export function assetConstName(locator: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < locator.length; i++) {
    const c = locator.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return "A_" + a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}
