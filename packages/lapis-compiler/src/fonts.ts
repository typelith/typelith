// Build side of fonts: metadata of font files. When a font is imported (`import inter from "./Inter.ttf"`), reads each face's family name, weight (the wght axis range
// for variable fonts), italic and width into the handle (FontAsset) and the manifest; the theme's fonts register families with them, and the run time matches by CSS rules
// (crates/lapis/src/font_assets).
//
// Formats: TTF / OTF (sfnt), TTC (one entry per face), WOFF (zlib, table by table), WOFF2 (brotli; the tables metadata needs, name / OS/2 / head / fvar, are never transformed
// in WOFF2: decompress the whole table stream and cut by the directory lengths; WOFF2 font collections are not supported). No subsetting.
// Decompression goes through the host seam #compress (Node: node:zlib). Bytes are read big-endian; out-of-range messages equal Node's Buffer.readUInt*BE (errors for bad fonts stay the same).
import * as zlib from "#compress";

/** A font that cannot be read (the macro turns it into `file:line:column: message`; assets.ts wraps it as AssetError). */
export class FontError extends Error {}

/** Format of a font file */
export type FontFormat = "truetype" | "opentype" | "collection" | "woff2" | "woff";

/** Metadata of one face */
export interface FontFace {
  index: number;
  family: string;
  subfamily: string;
  weight: number;
  weightMax: number;
  style: string;
  stretch: number;
  stretchMax: number;
}

/** Metadata of a font file: one entry per face for TTC, else one */
export interface FontInfo {
  format: FontFormat;
  faces: FontFace[];
}

/** Out-of-range read: the RangeError message of Node's Buffer.readUInt*BE */
function outOfRange(b: Uint8Array, i: number, width: number): RangeError {
  const max = b.length - width;
  return new RangeError(max < 0 ? "Attempt to access memory outside buffer bounds" : `The value of "offset" is out of range. It must be >= 0 and <= ${max}. Received ${i}`);
}

const ascii = (b: Uint8Array, i: number, n: number): string => {
  const s = b.subarray(i, i + n);
  let out = "";
  for (let k = 0; k < s.length; k++) out += String.fromCharCode(s[k]!);
  return out;
};
const u16 = (b: Uint8Array, i: number): number => {
  if (i < 0 || i + 2 > b.length) throw outOfRange(b, i, 2);
  return (b[i]! << 8) | b[i + 1]!;
};
const u32 = (b: Uint8Array, i: number): number => {
  if (i < 0 || i + 4 > b.length) throw outOfRange(b, i, 4);
  return b[i]! * 16777216 + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);
};
const fixed = (b: Uint8Array, i: number): number => {
  if (i < 0 || i + 4 > b.length) throw outOfRange(b, i, 4);
  return ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) / 65536;
};
/** One byte; reading past the end behaves like JS undefined in bit operations: 0 */
const byteAt = (b: Uint8Array, i: number): number => (i >= 0 && i < b.length ? b[i]! : 0);

/** Format of a font file (signature only); undefined if unrecognized. */
export function fontFormat(b: Uint8Array): FontFormat | undefined {
  if (b.length < 4) return undefined;
  const tag = ascii(b, 0, 4);
  if (u32(b, 0) === 0x00010000 || tag === "true") return "truetype";
  switch (tag) {
    case "OTTO":
      return "opentype";
    case "ttcf":
      return "collection";
    case "wOF2":
      return "woff2";
    case "wOFF":
      return "woff";
  }
  return undefined;
}

/** sfnt tables (table directory at offset `at`): tag to data */
function sfntTables(b: Uint8Array, at: number): Map<string, Uint8Array> {
  if (at + 12 > b.length) throw new FontError("truncated table directory");
  const n = u16(b, at + 4);
  const tables = new Map<string, Uint8Array>();
  for (let k = 0; k < n; k++) {
    const e = at + 12 + 16 * k;
    if (e + 16 > b.length) throw new FontError("truncated table directory");
    const off = u32(b, e + 8);
    const len = u32(b, e + 12);
    if (off + len > b.length) throw new FontError(`table '${ascii(b, e, 4)}' is outside the file`);
    tables.set(ascii(b, e, 4), b.subarray(off, off + len));
  }
  return tables;
}

function woffTables(b: Uint8Array): Map<string, Uint8Array> {
  const n = u16(b, 12);
  const tables = new Map<string, Uint8Array>();
  for (let k = 0; k < n; k++) {
    const e = 44 + 20 * k;
    const tag = ascii(b, e, 4);
    const off = u32(b, e + 4);
    const comp = u32(b, e + 8);
    const orig = u32(b, e + 12);
    if (off + comp > b.length) throw new FontError(`WOFF table '${tag}' is outside the file`);
    const raw = b.subarray(off, off + comp);
    tables.set(tag, comp < orig ? zlib.inflateSync(raw) : raw);
  }
  return tables;
}

const WOFF2_TAGS: readonly string[] = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];

function woff2Tables(b: Uint8Array): Map<string, Uint8Array> {
  if (ascii(b, 4, 4) === "ttcf") throw new FontError("WOFF2 font collections are not supported (use a .ttc or one WOFF2 file per face)");
  const n = u16(b, 12);
  let p = 48;
  const base128 = (): number => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const c = byteAt(b, p++);
      v = v * 128 + (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new FontError("bad UIntBase128 in the WOFF2 table directory");
  };
  const dir: { tag: string; len: number }[] = [];
  for (let k = 0; k < n; k++) {
    const flags = byteAt(b, p++);
    const idx = flags & 63;
    // a table number outside the known tables behaves like JS undefined (only 63 reaches past them: the list has 63 entries)
    const tag = idx === 63 ? ascii(b, p, 4) : (WOFF2_TAGS[idx] ?? "undefined");
    if (idx === 63) p += 4;
    const xf = flags >> 6;
    const orig = base128();
    // glyf / loca: version 0 is transformed; other tables: version 0 is untransformed
    const transformed = tag === "glyf" || tag === "loca" ? xf === 0 : xf !== 0;
    const len = transformed ? base128() : orig;
    dir.push({ tag, len });
  }
  const compressed = u32(b, 20);
  let stream: Uint8Array;
  try {
    stream = zlib.brotliDecompressSync(b.subarray(p, p + compressed));
  } catch (e) {
    throw new FontError(`cannot decompress the WOFF2 font (${e instanceof Error ? e.message : String(e)})`);
  }
  const tables = new Map<string, Uint8Array>();
  let at = 0;
  for (const { tag, len } of dir) {
    tables.set(tag, stream.subarray(at, at + len));
    at += len;
  }
  return tables;
}

/** Big-endian UTF-16 to string (like Node's swap16 + utf16le; odd length throws as swap16 does) */
function utf16be(raw: Uint8Array): string {
  if (raw.length % 2 !== 0) throw new RangeError("Buffer size must be a multiple of 16-bits");
  let out = "";
  for (let k = 0; k + 1 < raw.length; k += 2) out += String.fromCharCode((raw[k]! << 8) | raw[k + 1]!);
  return out;
}

/** String of id in the name table: Windows (3) English (0x409) first, then any Windows, Unicode (0), Mac Roman (1) */
function nameOf(t: Uint8Array | undefined, id: number): string | undefined {
  if (t === undefined || t.length < 6) return undefined;
  const count = u16(t, 2);
  const store = u16(t, 4);
  let best: string | undefined;
  let rank = 99;
  for (let k = 0; k < count; k++) {
    const r = 6 + 12 * k;
    if (r + 12 > t.length) break;
    const platform = u16(t, r);
    const lang = u16(t, r + 4);
    const nid = u16(t, r + 6);
    const len = u16(t, r + 8);
    const off = u16(t, r + 10);
    if (nid !== id) continue;
    const rk = platform === 3 && lang === 0x409 ? 0 : platform === 3 ? 1 : platform === 0 ? 2 : platform === 1 ? 3 : 9;
    if (rk >= rank) continue;
    const raw = t.subarray(store + off, store + off + len);
    best = platform === 1 ? ascii(raw, 0, raw.length) : utf16be(raw);
    rank = rk;
  }
  return best;
}

const WIDTH_CLASS: readonly number[] = [100, 50, 62.5, 75, 87.5, 100, 112.5, 125, 150, 200];

/** Metadata of one face: { index, family, subfamily, weight, weightMax, style, stretch, stretchMax } */
function faceOf(tables: Map<string, Uint8Array>, index: number): FontFace {
  const name = tables.get("name");
  const os2 = tables.get("OS/2");
  const head = tables.get("head");
  const fvar = tables.get("fvar");
  const family = nameOf(name, 16) ?? nameOf(name, 1);
  if (family === undefined || family === "") throw new FontError("the font has no family name (name table id 1 / 16)");
  const subfamily = nameOf(name, 17) ?? nameOf(name, 2) ?? "Regular";
  let weight = 400;
  let stretch = 100;
  let style = "normal";
  if (os2 !== undefined && os2.length >= 8) {
    let w = u16(os2, 4);
    // a few old fonts write 1..9
    if (w >= 1 && w <= 9) w *= 100;
    if (w >= 1 && w <= 1000) weight = w;
    const wc = u16(os2, 6);
    if (wc >= 1 && wc <= 9) stretch = WIDTH_CLASS[wc]!;
  }
  if (os2 !== undefined && os2.length >= 64) {
    const sel = u16(os2, 62);
    style = sel & 1 ? "italic" : sel & 0x200 ? "oblique" : "normal";
  } else if (head !== undefined && head.length >= 46 && u16(head, 44) & 2) style = "italic";
  let weightMax = weight;
  let stretchMax = stretch;
  if (fvar !== undefined && fvar.length >= 16) {
    const axesAt = u16(fvar, 4);
    const count = u16(fvar, 8);
    const size = u16(fvar, 10);
    for (let k = 0; k < count; k++) {
      const a = axesAt + k * size;
      if (a + 20 > fvar.length) break;
      const tag = ascii(fvar, a, 4);
      const min = fixed(fvar, a + 4);
      const max = fixed(fvar, a + 12);
      if (tag === "wght") {
        weight = Math.max(1, min);
        weightMax = Math.min(1000, max);
      }
      if (tag === "wdth") {
        stretch = min;
        stretchMax = max;
      }
    }
  }
  return { index, family, subfamily, weight, weightMax, style, stretch, stretchMax };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Metadata of a font file: { format, faces: [{ index, family, subfamily, weight, weightMax, style, stretch, stretchMax }] } (one per face for TTC, else one).
 * Throws FontError when unreadable.
 */
export function fontInfo(b: Uint8Array): FontInfo {
  const format = fontFormat(b);
  if (format === undefined) throw new FontError("not a TrueType / OpenType / WOFF font");
  try {
    if (format === "collection") {
      const n = u32(b, 8);
      if (n === 0 || 12 + 4 * n > b.length) throw new FontError("bad font collection header");
      const faces: FontFace[] = [];
      for (let k = 0; k < n; k++) faces.push(faceOf(sfntTables(b, u32(b, 12 + 4 * k)), k));
      return { format, faces };
    }
    const tables = format === "woff2" ? woff2Tables(b) : format === "woff" ? woffTables(b) : sfntTables(b, 0);
    return { format, faces: [faceOf(tables, 0)] };
  } catch (e) {
    if (e instanceof FontError) throw e;
    throw new FontError(`the font is damaged (${messageOf(e)})`);
  }
}

/** CSS format(): for the src of @font-face */
export const CSS_FORMAT: Record<string, string> = { truetype: "truetype", opentype: "opentype", collection: "collection", woff: "woff", woff2: "woff2" };
