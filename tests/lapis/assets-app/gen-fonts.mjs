// Test fonts (node tests/lapis/assets-app/gen-fonts.mjs; checked in, a few KB): the "App Sans" family, every visible ASCII character is a filled rectangle,
// faces have different advances (Regular 0.5 em, Bold 0.7 em, Italic 0.6 em), so the text width a program measures says which face was used. One per format:
// Regular is TTF, Bold is WOFF2 (real brotli; glyf / loca null transform), Italic is WOFF (zlib). The glyphs are self-drawn rectangles with no copyright concerns.
//
// Also used by the unit tests of lapis-compiler: buildFont (including fvar of variable fonts), woff2Of, woff1Of, collectionOf.
import { brotliCompressSync, deflateSync, constants } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

const be16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff); return b; };
const be32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const fixed = (v) => be32(Math.round(v * 65536));
const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);

function checksum(b) {
  const p = pad4(b);
  let s = 0;
  for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0;
  return s;
}

/** sfnt bytes: tables = [[tag, Buffer]] (directory written sorted by tag) */
export function sfnt(tables, flavor = 0x00010000) {
  const sorted = [...tables].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const n = sorted.length;
  const es = Math.floor(Math.log2(n));
  const head = [be32(flavor), be16(n), be16(16 * 2 ** es), be16(es), be16(n * 16 - 16 * 2 ** es)];
  let offset = 12 + 16 * n;
  const dir = [], body = [];
  for (const [tag, data] of sorted) {
    dir.push(Buffer.from(tag, "latin1"), be32(checksum(data)), be32(offset), be32(data.length));
    body.push(pad4(data));
    offset += pad4(data).length;
  }
  return Buffer.concat([...head, ...dir, ...body]);
}

/** sfnt → [[tag, Buffer]] (directory order) */
export function tablesOf(font, at = 0) {
  const n = font.readUInt16BE(at + 4);
  const out = [];
  for (let k = 0; k < n; k++) {
    const e = at + 12 + 16 * k;
    out.push([font.toString("latin1", e, e + 4), font.subarray(font.readUInt32BE(e + 8), font.readUInt32BE(e + 8) + font.readUInt32BE(e + 12))]);
  }
  return out;
}

function nameTable(records) {
  const strs = records.map(([id, s]) => [id, Buffer.from(s, "utf16le").swap16()]);
  const head = [be16(0), be16(strs.length), be16(6 + 12 * strs.length)];
  const recs = [];
  let off = 0;
  for (const [id, b] of strs) { recs.push(be16(3), be16(1), be16(0x409), be16(id), be16(b.length), be16(off)); off += b.length; }
  return Buffer.concat([...head, ...recs, ...strs.map(([, b]) => b)]);
}

/**
 * One TrueType font: each visible ASCII character (33..126) is a filled rectangle, space is blank.
 * { family, subfamily, weight, italic, oblique, advance (units, upem 1000), widthClass (1..9), variable: { wght?: [min, def, max], wdth?: [...] },
 *   typographic: { family, subfamily } (name 16 / 17)}
 */
export function buildFont({ family, subfamily = "Regular", weight = 400, italic = false, oblique = false, advance = 500, widthClass = 5, variable, typographic }) {
  const upem = 1000, ascent = 800, descent = -200;
  const codes = [];
  for (let c = 32; c <= 126; c++) codes.push(c);
  const glyphs = [{ adv: advance, box: [60, 0, advance - 60, 700] }]; // .notdef
  for (const c of codes) glyphs.push({ adv: advance, box: c === 32 ? null : [Math.round(advance * 0.12), 0, Math.round(advance * 0.88), 600 + (c % 7) * 10] });
  const glyf = [], loca = [];
  let off = 0;
  for (const g of glyphs) {
    loca.push(be32(off));
    if (!g.box) continue;
    const [x0, y0, x1, y1] = g.box;
    const pts = [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
    const parts = [be16(1), be16(x0), be16(y0), be16(x1), be16(y1), be16(3), be16(0), Buffer.from([1, 1, 1, 1])];
    let px = 0, py = 0;
    for (const [x] of pts) { parts.push(be16(x - px)); px = x; }
    for (const [, y] of pts) { parts.push(be16(y - py)); py = y; }
    const b = pad4(Buffer.concat(parts));
    glyf.push(b);
    off += b.length;
  }
  loca.push(be32(off));
  const n = glyphs.length;
  const head = Buffer.concat([be32(0x10000), be32(0x10000), be32(0), be32(0x5f0f3cf5), be16(0x000b), be16(upem), Buffer.alloc(16),
    be16(0), be16(descent), be16(advance), be16(ascent), be16((weight >= 700 ? 1 : 0) | (italic ? 2 : 0)), be16(8), be16(2), be16(1), be16(0)]);
  const hhea = Buffer.concat([be32(0x10000), be16(ascent), be16(descent), be16(0), be16(advance), be16(0), be16(0), be16(advance), be16(1), be16(0), be16(0), Buffer.alloc(8), be16(0), be16(n)]);
  const maxp = Buffer.concat([be32(0x10000), be16(n), be16(4), be16(1), be16(0), be16(0), be16(2), Buffer.alloc(16)]);
  const hmtx = Buffer.concat(glyphs.map((g) => Buffer.concat([be16(g.adv), be16(g.box ? g.box[0] : 0)])));
  // cmap: 3/1 format 4, one segment 32..126 (idDelta: glyph number = code point − 31), plus the closing 0xFFFF segment
  const seg = [[32, 126, 1 - 32], [0xffff, 0xffff, 1]];
  const sc = seg.length;
  const f4 = Buffer.concat([be16(4), be16(16 + 8 * sc), be16(0), be16(sc * 2), be16(2 * 2 ** Math.floor(Math.log2(sc))), be16(Math.floor(Math.log2(sc))), be16(2 * sc - 2 * 2 ** Math.floor(Math.log2(sc))),
    ...seg.map((s) => be16(s[1])), be16(0), ...seg.map((s) => be16(s[0])), ...seg.map((s) => be16(s[2])), ...seg.map(() => be16(0))]);
  const cmap = Buffer.concat([be16(0), be16(1), be16(3), be16(1), be32(12), f4]);
  const fsSelection = italic ? 0x01 : oblique ? 0x200 : weight >= 700 ? 0x20 : 0x40;
  const os2 = Buffer.concat([be16(4), be16(advance), be16(weight), be16(widthClass), be16(0), Buffer.alloc(20), be16(0), Buffer.alloc(10), Buffer.alloc(16),
    Buffer.from("LITH"), be16(fsSelection), be16(32), be16(126), be16(ascent), be16(descent), be16(0), be16(ascent), be16(-descent), Buffer.alloc(8), Buffer.alloc(10)]);
  const post = Buffer.concat([be32(0x30000), Buffer.alloc(28)]);
  const ps = (family + "-" + subfamily).replace(/[^A-Za-z0-9-]/g, "");
  const names = [[1, family], [2, subfamily], [4, family + " " + subfamily], [6, ps]];
  if (typographic) names.push([16, typographic.family], [17, typographic.subfamily]);
  const tables = [["OS/2", os2], ["cmap", cmap], ["glyf", Buffer.concat(glyf)], ["head", head], ["hhea", hhea], ["hmtx", hmtx], ["loca", Buffer.concat(loca)], ["maxp", maxp], ["post", post]];
  if (variable) {
    const axes = Object.entries(variable);
    axes.forEach((_, i) => names.push([256 + i, axes[i][0]]));
    const fvar = Buffer.concat([be16(1), be16(0), be16(16), be16(2), be16(axes.length), be16(20), be16(0), be16(axes.length * 4 + 4),
      ...axes.flatMap(([tag, [min, def, max]], i) => [Buffer.from(tag, "latin1"), fixed(min), fixed(def), fixed(max), be16(0), be16(256 + i)])]);
    tables.push(["fvar", fvar]);
  }
  tables.push(["name", nameTable(names)]);
  return sfnt(tables);
}

const KNOWN = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];

function base128(v) {
  const out = [v & 0x7f];
  for (v = Math.floor(v / 128); v > 0; v = Math.floor(v / 128)) out.unshift((v & 0x7f) | 0x80);
  return Buffer.from(out);
}

/** WOFF2 (glyf / loca use the null transform, version 3; table data brotli compressed) */
export function woff2Of(font) {
  let tables = tablesOf(font);
  const g = tables.findIndex(([t]) => t === "glyf");
  if (g >= 0) {
    const loca = tables.find(([t]) => t === "loca");
    tables = tables.filter(([t]) => t !== "loca");
    tables.splice(tables.findIndex(([t]) => t === "glyf") + 1, 0, loca);
  }
  const dir = [];
  for (const [tag, data] of tables) {
    const i = KNOWN.indexOf(tag);
    const xf = tag === "glyf" || tag === "loca" ? 3 << 6 : 0;
    dir.push(i >= 0 ? Buffer.from([i | xf]) : Buffer.concat([Buffer.from([63 | xf]), Buffer.from(tag, "latin1")]), base128(data.length));
  }
  const stream = brotliCompressSync(Buffer.concat(tables.map(([, d]) => d)), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
  const total = 12 + 16 * tables.length + tables.reduce((s, [, d]) => s + pad4(d).length, 0);
  const header = Buffer.concat([Buffer.from("wOF2"), font.subarray(0, 4), be32(0), be16(tables.length), be16(0), be32(total), be32(stream.length), be16(1), be16(0), Buffer.alloc(20)]);
  const out = pad4(Buffer.concat([header, ...dir, stream]));
  out.writeUInt32BE(out.length, 8);
  return out;
}

/** WOFF 1.0 (zlib per table, stored when compression does not help) */
export function woff1Of(font) {
  const tables = tablesOf(font).sort(([a], [b]) => (a < b ? -1 : 1));
  const n = tables.length;
  let offset = 44 + 20 * n;
  const dir = [], body = [];
  for (const [tag, data] of tables) {
    const z = deflateSync(data, { level: 9 });
    const stored = z.length < data.length ? z : data;
    dir.push(Buffer.from(tag, "latin1"), be32(offset), be32(stored.length), be32(data.length), be32(checksum(data)));
    body.push(pad4(stored));
    offset += pad4(stored).length;
  }
  const total = 12 + 16 * n + tables.reduce((s, [, d]) => s + pad4(d).length, 0);
  return Buffer.concat([Buffer.from("wOFF"), font.subarray(0, 4), be32(offset), be16(n), be16(0), be32(total), be16(1), be16(0), Buffer.alloc(20), ...dir, ...body]);
}

/** TTC: several sfnts in one collection (tables not shared) */
export function collectionOf(fonts) {
  const header = 12 + 4 * fonts.length;
  const out = [Buffer.from("ttcf"), be32(0x10000), be32(fonts.length)];
  let at = header;
  const bodies = [];
  for (const f of fonts) {
    out.push(be32(at));
    // table offsets are relative to the whole file: rewrite this sfnt's table directory to absolute offsets
    const copy = Buffer.from(f);
    const n = copy.readUInt16BE(4);
    for (let k = 0; k < n; k++) copy.writeUInt32BE(copy.readUInt32BE(12 + 16 * k + 8) + at, 12 + 16 * k + 8);
    bodies.push(pad4(copy));
    at += pad4(copy).length;
  }
  return Buffer.concat([...out, ...bodies]);
}

/** The three faces of the test family (advance: advance of each character, units / 1000 em) */
export const APP_SANS = {
  regular: { family: "App Sans", subfamily: "Regular", weight: 400, advance: 500 },
  bold: { family: "App Sans", subfamily: "Bold", weight: 700, advance: 700 },
  italic: { family: "App Sans", subfamily: "Italic", weight: 400, italic: true, advance: 600 },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = join(HERE, "fonts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "AppSans-Regular.ttf"), buildFont(APP_SANS.regular));
  writeFileSync(join(dir, "AppSans-Bold.woff2"), woff2Of(buildFont(APP_SANS.bold)));
  writeFileSync(join(dir, "AppSans-Italic.woff"), woff1Of(buildFont(APP_SANS.italic)));
}
