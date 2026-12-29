#!/usr/bin/env node
// Generates crates/lapis/fontdata.json (neutral data; Rust's fontdata.rs is generated from it and not checked in): outlines and advances of one font embedded in the compositor thread (ASCII 32..126).
// The source is Liberation Sans Regular 2.x (SIL OFL 1.1, full license in crates/lapis/FONT-LICENSE.txt). The OFL allows distributing the font and derivatives
// with software, but derivatives may not use the reserved names (Liberation, Arimo), so the data here is called lith-sans. Quadratic curves are flattened here to polylines within a tolerance (font units)
// and the compositor thread rasterizes on demand (grayscale antialiasing) into the glyph atlas.
//   node tools/lapis/gen-ui-font.mjs [font file] && node tools/gen.mjs   (the written JSON is checked in, the generated output is not)
// --mono: generates the monospace font lith-mono instead (derived from Liberation Mono Regular 2.x, same license) into packages/lapis-compiler/data/lith-mono.txt:
// the outlines are not compiled into lapis itself; programs using mono register them in the style module by lapis-compiler (fonts(data), pulled in on demand like icons). The format is one base64 line,
// little endian: u16 glyph count, contour count, point count, unitsPerEm, advance, i16 ascent, descent, then u16 firstContour[glyphs + 1], u16 contourEnds[contours],
// i16 points[points × 2], i16 bounds[glyphs × 4] (the tables of fontdata.json; crates/lapis/src/fonts.rs parses them and checks advance and metrics).
//   node tools/lapis/gen-ui-font.mjs --mono [font file]
import { parse } from "../lib/cli.mjs";
import { emit } from "../lib/generated.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { positionals, values } = parse(process.argv.slice(2), [], ["check", "mono"]);
const output = text => emit(OUT, text, values.check);
const MONO = values.mono;
const SRC = positionals[0] ?? (MONO ? "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf" : "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf");
const OUT = MONO ? join(ROOT, "packages/lapis-compiler/data/lith-mono.txt") : join(ROOT, "crates/lapis", "fontdata.json");
const TOL = 2; // flattening tolerance (font units; about 0.001 em at 2048 per em)

const buf = readFileSync(SRC);
const u16 = (o) => buf.readUInt16BE(o);
const i16 = (o) => buf.readInt16BE(o);
const u32 = (o) => buf.readUInt32BE(o);
const tables = new Map();
for (let i = 0, n = u16(4); i < n; i++) {
  const r = 12 + i * 16;
  tables.set(buf.toString("latin1", r, r + 4), { off: u32(r + 8), len: u32(r + 12) });
}
const T = (n) => {
  const t = tables.get(n);
  if (!t) throw new Error("missing table " + n);
  return t.off;
};
const head = T("head"), hhea = T("hhea"), maxp = T("maxp"), hmtx = T("hmtx"), loca = T("loca"), glyf = T("glyf"), cmap = T("cmap");
const unitsPerEm = u16(head + 18);
const locFormat = i16(head + 50);
const ascender = i16(hhea + 4), descender = i16(hhea + 6), lineGap = i16(hhea + 8);
const numHMetrics = u16(hhea + 34);
const numGlyphs = u16(maxp + 4);
const glyphOffset = (g) => (locFormat === 0 ? u16(loca + g * 2) * 2 : u32(loca + g * 4));
const advance = (g) => u16(hmtx + Math.min(g, numHMetrics - 1) * 4);

// cmap: format 4 (BMP)
function glyphOf(cp) {
  for (let i = 0, n = u16(cmap + 2); i < n; i++) {
    const r = cmap + 4 + i * 8;
    const sub = cmap + u32(r + 4);
    if (u16(sub) !== 4) continue;
    const segX2 = u16(sub + 6);
    const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    for (let s = 0; s < segX2 / 2; s++) {
      const end = u16(ends + s * 2), start = u16(starts + s * 2);
      if (cp > end || cp < start) continue;
      const ro = u16(ranges + s * 2);
      if (ro === 0) return (cp + u16(deltas + s * 2)) & 0xffff;
      const g = u16(ranges + s * 2 + ro + (cp - start) * 2);
      return g === 0 ? 0 : (g + u16(deltas + s * 2)) & 0xffff;
    }
  }
  return 0;
}

// glyph outlines: each contour is a point list of { x, y, on } (composite glyphs expanded by offset)
function contoursOf(g, dx = 0, dy = 0, depth = 0) {
  const off = glyphOffset(g);
  if (g + 1 >= numGlyphs + 1 || glyphOffset(g + 1) === off) return [];
  const p = glyf + off;
  const nc = i16(p);
  if (nc < 0) {
    // composite glyphs: only translation is supported (enough for the ASCII range)
    if (depth > 4) throw new Error("composite too deep");
    let q = p + 10;
    const out = [];
    for (;;) {
      const flags = u16(q), sub = u16(q + 2);
      q += 4;
      let ax, ay;
      if (flags & 1) {
        ax = i16(q);
        ay = i16(q + 2);
        q += 4;
      } else {
        ax = buf.readInt8(q);
        ay = buf.readInt8(q + 1);
        q += 2;
      }
      if (!(flags & 2)) throw new Error("composite with point matching");
      if (flags & 8) q += 2;
      else if (flags & 0x40) q += 4;
      else if (flags & 0x80) q += 8;
      out.push(...contoursOf(sub, dx + ax, dy + ay, depth + 1));
      if (!(flags & 0x20)) break;
    }
    return out;
  }
  const endPts = [];
  for (let i = 0; i < nc; i++) endPts.push(u16(p + 10 + i * 2));
  const n = nc === 0 ? 0 : endPts[nc - 1] + 1;
  let q = p + 10 + nc * 2;
  q += 2 + u16(q); // instructions
  const flags = [];
  while (flags.length < n) {
    const f = buf[q++];
    flags.push(f);
    if (f & 8) {
      let r = buf[q++];
      while (r-- > 0) flags.push(f);
    }
  }
  const xs = [], ys = [];
  let v = 0;
  for (const f of flags) {
    if (f & 2) v += f & 16 ? buf[q++] : -buf[q++];
    else if (!(f & 16)) (v += i16(q)), (q += 2);
    xs.push(v);
  }
  v = 0;
  for (const f of flags) {
    if (f & 4) v += f & 32 ? buf[q++] : -buf[q++];
    else if (!(f & 32)) (v += i16(q)), (q += 2);
    ys.push(v);
  }
  const out = [];
  let s = 0;
  for (const e of endPts) {
    const c = [];
    for (let i = s; i <= e; i++) c.push({ x: xs[i] + dx, y: ys[i] + dy, on: (flags[i] & 1) !== 0 });
    out.push(c);
    s = e + 1;
  }
  return out;
}

// contours of quadratic curves → polylines (closed, start point not repeated)
function flatten(c) {
  if (c.length === 0) return [];
  // fill in the implied on-curve points and start at an on-curve point
  const pts = [];
  for (let i = 0; i < c.length; i++) {
    const a = c[i], b = c[(i + 1) % c.length];
    pts.push(a);
    if (!a.on && !b.on) pts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  }
  let k = pts.findIndex((p) => p.on);
  const ring = [...pts.slice(k), ...pts.slice(0, k)];
  const out = [];
  for (let i = 0; i < ring.length; ) {
    const a = ring[i];
    out.push([a.x, a.y]);
    const b = ring[(i + 1) % ring.length];
    if (b.on) {
      i++;
      continue;
    }
    const e = ring[(i + 2) % ring.length];
    // number of segments: with d the distance from the control point to the chord midpoint, the error is about d / (4 n²)
    const d = Math.hypot((a.x + e.x) / 2 - b.x, (a.y + e.y) / 2 - b.y);
    const segs = Math.max(1, Math.ceil(Math.sqrt(d / (4 * TOL))));
    for (let s = 1; s < segs; s++) {
      const t = s / segs, u = 1 - t;
      out.push([u * u * a.x + 2 * u * t * b.x + t * t * e.x, u * u * a.y + 2 * u * t * b.y + t * t * e.y]);
    }
    i += 2;
  }
  // drop duplicate adjacent points
  return out.map(([x, y]) => [Math.round(x), Math.round(y)]).filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
}

const FIRST = 32, LAST = 126;
const advances = [], firstContour = [], contourEnds = [], points = [], bounds = [];
for (let cp = FIRST; cp <= LAST; cp++) {
  const g = glyphOf(cp);
  advances.push(advance(g));
  firstContour.push(contourEnds.length);
  let x0 = 0, y0 = 0, x1 = 0, y1 = 0, any = false;
  for (const c of contoursOf(g)) {
    const pl = flatten(c);
    if (pl.length < 3) continue;
    for (const [x, y] of pl) {
      points.push(x, y);
      if (!any) (x0 = x1 = x), (y0 = y1 = y), (any = true);
      x0 = Math.min(x0, x), x1 = Math.max(x1, x), y0 = Math.min(y0, y), y1 = Math.max(y1, y);
    }
    contourEnds.push(points.length / 2);
  }
  bounds.push(x0, y0, x1, y1);
}
firstContour.push(contourEnds.length);

if (MONO) {
  if (new Set(advances).size !== 1) throw new Error("lith-mono: the advances are not all equal");
  const header = [advances.length, contourEnds.length, points.length / 2, unitsPerEm, advances[0], ascender, descender];
  const words = [...header, ...firstContour, ...contourEnds, ...points, ...bounds];
  const bytes = Buffer.alloc(words.length * 2);
  words.forEach((w, i) => bytes.writeUInt16LE(w & 0xffff, i * 2));
  output(`# lith-mono: outlines of Liberation Mono Regular 2.x (SIL OFL 1.1, full license in LITH-MONO-LICENSE.txt), ASCII ${FIRST}..${LAST}.\n` +
    `# Generated by tools/lapis/gen-ui-font.mjs --mono. Do not edit; see the comments there for the format.\n` + bytes.toString("base64") + "\n");
  console.log(`wrote ${OUT}: ${advances.length} glyphs, ${contourEnds.length} contours, ${points.length / 2} points, ${bytes.length} bytes`);
  process.exit(0);
}
const j = JSON.stringify;
const table = (name, type, vals, doc) => {
  const l = [];
  for (let i = 0; i < vals.length; i += 24) l.push("        " + vals.slice(i, i + 24).join(", "));
  return `    {\n      "name": ${j(name)},\n      "type": ${j(type)},\n      "doc": ${j(doc)},\n      "values": [\n${l.join(",\n")}\n      ]\n    }`;
};
const consts = [
  ["UNITS_PER_EM", "i32", unitsPerEm],
  ["ASCENT", "i32", ascender],
  ["DESCENT", "i32", descender],
  ["LINE_GAP", "i32", lineGap],
  ["FIRST_CODE", "u32", FIRST],
  ["GLYPH_COUNT", "u32", LAST - FIRST + 1],
];
const comment = [
  "Generated by tools/lapis/gen-ui-font.mjs. Do not edit. lith-sans: outlines of Liberation Sans Regular 2.x (SIL OFL 1.1, see FONT-LICENSE.txt in this directory),",
  `ASCII ${FIRST}..${LAST}; quadratic curves are flattened to polylines (font units, y up). Glyph number = code point - ${FIRST}.`,
];
const out = `{
  "comment": ${j(comment)},
  "consts": [
${consts.map(([name, type, value]) => "    " + j({ name, type, value })).join(",\n")}
  ],
  "tables": [
${[
  table("advances", "u16", advances, "advance width of each glyph"),
  table("firstContour", "u16", firstContour, "the contours of glyph g are [firstContour[g], firstContour[g + 1])"),
  table("contourEnds", "u16", contourEnds, "the points of contour c are [contourEnds[c - 1], contourEnds[c]) (the first starts at 0)"),
  table("points", "i16", points, "points (x, y alternating)"),
  table("bounds", "i16", bounds, "bounding box x0, y0, x1, y1 of each glyph (0 for an empty glyph)"),
].join(",\n")}
  ]
}
`;
output(out);
console.log(`wrote ${OUT}: ${LAST - FIRST + 1} glyphs, ${contourEnds.length} contours, ${points.length / 2} points`);
