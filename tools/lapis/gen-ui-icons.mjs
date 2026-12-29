#!/usr/bin/env node
// Generates packages/lapis-compiler/data/lucide.txt: the Lucide icons (ISC, full license in
// packages/lapis-compiler/data/LUCIDE-LICENSE.txt) converted into our compact format. The compile-time JSX transform takes icons used by name (packages/lapis-compiler/src/icons.ts),
// joins them into an ASCII string registered at the entry (`__ui.registerIcons("…")`); the compositor thread rasterizes strokes into masks on demand (crates/lapis/src/atlas.rs).
//
// Source: an official Lucide npm package: lucide-react (`__iconData` of `dist/esm/icons/*.mjs`) or lucide-static (`icons/*.svg`), whichever the directory is.
//   node tools/lapis/gen-ui-icons.mjs <package dir>      e.g. node tools/lapis/gen-ui-icons.mjs …/node_modules/lucide-react
// Only reads the text of source files (elements and attributes by regex), never executes package code.
//
// Format (one icon per line, `name data`; an alias is `alias =name`; lines starting with # are comments). The data is a path in 24×24 design coordinates (y down), strokes only
// (Lucide always uses stroke-width 2 with round caps and joins; fill="currentColor" appears only on small circles of radius ≤ 1, already covered by the stroke, ignored):
//   p x y            starts a subpath (moveto)
//   q x y …          line to (may be followed by more pairs)
//   r x1 y1 x2 y2 x y …  cubic Bezier (several groups)
//   s                close (line back to the start)
// A number is two characters: q = round(c × 64) + 1024 (0..4095, c ∈ [-16, 48)), characters 48 + (q >> 6) and 48 + (q & 63) ('0'..'o'); commands are 'p'..'s'.
// Arcs, circles, ellipses and rounded rectangles are turned into cubic Beziers here (segments of ≤ 90°) and quadratics raised to cubics, so the runtime only has lines and cubics.
import { parse } from "../lib/cli.mjs";
import { emit } from "../lib/generated.mjs";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_DIR = join(ROOT, "packages/lapis-compiler", "data");
const OUT = join(OUT_DIR, "lucide.txt");
const LICENSE_OUT = join(OUT_DIR, "LUCIDE-LICENSE.txt");

const { positionals: [pkgDir], values: { check } } = parse(process.argv.slice(2), [], ["check"]);
if (!pkgDir) {
  console.error("usage: node tools/lapis/gen-ui-icons.mjs <lucide-react or lucide-static package dir>");
  process.exit(2);
}
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

// ───────── reading sources: each icon is { name, aliases, elements: [[tag, attrs]] } ─────────
function attrsOf(s) {
  const a = {};
  for (const m of s.matchAll(/([A-Za-z][\w-]*)\s*[:=]\s*"([^"]*)"/g)) a[m[1]] = m[2];
  return a;
}

function readReact(dir) {
  const icons = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".mjs")) continue;
    const text = readFileSync(join(dir, f), "utf8");
    const m = text.match(/const __iconData = \{([\s\S]*?)\n\};/);
    if (!m) continue; // alias file (only a re-export)
    const body = m[1];
    const name = body.match(/name: "([^"]+)"/)[1];
    const elements = [...body.matchAll(/\[\s*"(\w+)",\s*\{([^}]*)\}\s*\]/g)].map((e) => [e[1], attrsOf(e[2])]);
    const al = body.match(/aliases: \[([^\]]*)\]/);
    const aliases = al ? [...al[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
    // every element carries a key: a mismatched count means not all were recognized (the source layout changed)
    const keys = (body.match(/\bkey: "/g) ?? []).length;
    if (elements.length === 0 || keys !== elements.length) throw new Error(`${f}: read ${elements.length} elements, ${keys} keys`);
    icons.push({ name, aliases, elements });
  }
  return icons;
}

function readStatic(dir) {
  const icons = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".svg")) continue;
    const text = readFileSync(join(dir, f), "utf8").replace(/<svg[^>]*>/, "").replace(/<\/svg>/, "");
    const elements = [...text.matchAll(/<(\w+)\s([^>]*?)\/?>/g)].map((e) => [e[1], attrsOf(e[2])]);
    icons.push({ name: f.slice(0, -4), aliases: [], elements });
  }
  return icons;
}

const reactDir = join(pkgDir, "dist", "esm", "icons");
const staticDir = join(pkgDir, "icons");
const icons = existsSync(reactDir) ? readReact(reactDir) : readStatic(staticDir);
if (icons.length === 0) throw new Error("no icons found under " + pkgDir);

// ───────── geometry: subpath = { start: [x, y], segs: [["L", x, y] | ["C", x1, y1, x2, y2, x, y]], closed } ─────────
const num = (a, k) => {
  const v = Number(a[k] ?? 0);
  if (!Number.isFinite(v)) throw new Error(`bad number ${k}=${a[k]}`);
  return v;
};

class Path {
  constructor() {
    this.subs = [];
    this.cur = null;
    this.x = 0;
    this.y = 0;
  }
  move(x, y) {
    this.cur = { start: [x, y], segs: [], closed: false };
    this.subs.push(this.cur);
    this.x = x;
    this.y = y;
  }
  ensure() {
    if (this.cur === null) this.move(this.x, this.y);
  }
  line(x, y) {
    this.ensure();
    this.cur.segs.push(["L", x, y]);
    this.x = x;
    this.y = y;
  }
  cubic(x1, y1, x2, y2, x, y) {
    this.ensure();
    this.cur.segs.push(["C", x1, y1, x2, y2, x, y]);
    this.x = x;
    this.y = y;
  }
  close() {
    if (this.cur === null) return;
    this.cur.closed = true;
    [this.x, this.y] = this.cur.start;
    // a drawing command after close starts a new subpath at the start point (SVG rule)
    const s = this.cur.start;
    this.cur = null;
    this.x = s[0];
    this.y = s[1];
  }
  // SVG elliptical arc (endpoint parameterization, SVG 1.1 appendix F.6.5) → cubic Beziers of ≤ 90° each
  arc(rx, ry, rot, large, sweep, x, y) {
    const x0 = this.x, y0 = this.y;
    if (x0 === x && y0 === y) return;
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    if (rx === 0 || ry === 0) {
      this.line(x, y);
      return;
    }
    const phi = (rot * Math.PI) / 180;
    const cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) {
      rx *= Math.sqrt(lam);
      ry *= Math.sqrt(lam);
    }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let co = Math.sqrt(Math.max(0, num2 / den));
    if (large === sweep) co = -co;
    const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
    const cx = cos * cxp - sin * cyp + (x0 + x) / 2, cy = sin * cxp + cos * cyp + (y0 + y) / 2;
    const ang = (ux, uy, vx, vy) => {
      const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      return a;
    };
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
    const d = dt / n;
    const k = (4 / 3) * Math.tan(d / 4);
    const pt = (t) => {
      const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
      return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy];
    };
    const der = (t) => {
      const ex = -rx * Math.sin(t), ey = ry * Math.cos(t);
      return [cos * ex - sin * ey, sin * ex + cos * ey];
    };
    let t = t1;
    for (let i = 0; i < n; i++) {
      const a = pt(t), b = i === n - 1 ? [x, y] : pt(t + d);
      const da = der(t), db = der(t + d);
      this.cubic(a[0] + k * da[0], a[1] + k * da[1], b[0] - k * db[0], b[1] - k * db[1], b[0], b[1]);
      t += d;
    }
  }
}

// SVG path data (all commands, both cases; the two arc flags may be written without separators)
function parsePath(d, p) {
  // each <path> starts at (0, 0) by itself (a leading m is relative to the origin)
  p.cur = null;
  p.x = 0;
  p.y = 0;
  const toks = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)/y;
  let pos = 0;
  while (pos < d.length) {
    re.lastIndex = pos;
    const m = re.exec(d);
    if (!m) throw new Error(`bad path data at ${pos}: ${d}`);
    if (m[1]) toks.push(m[1]);
    else if (m[2]) toks.push(m[2]);
    pos = re.lastIndex;
  }
  let i = 0;
  let cmd = "";
  let lastC = null; // second control point of the previous cubic (for S)
  let lastQ = null; // control point of the previous quadratic (for T)
  const isCmd = (t) => /^[A-Za-z]$/.test(t);
  // arc flag: one 0 / 1 character, which may be glued to the following number in the token ("011")
  const flag = () => {
    const t = toks[i];
    if (t === "0" || t === "1") {
      i++;
      return Number(t);
    }
    if (t[0] === "0" || t[0] === "1") {
      toks[i] = t.slice(1);
      return Number(t[0]);
    }
    throw new Error("bad arc flag " + t);
  };
  const n = () => {
    const t = toks[i++];
    if (t === undefined || isCmd(t)) throw new Error("missing number in " + d);
    return Number(t);
  };
  while (i < toks.length) {
    if (isCmd(toks[i])) cmd = toks[i++];
    else if (cmd === "") throw new Error("path data starts with a number: " + d);
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? p.x : 0, oy = rel ? p.y : 0;
    const C = cmd.toUpperCase();
    let nextC = null, nextQ = null;
    switch (C) {
      case "M": {
        const x = n() + ox, y = n() + oy;
        p.move(x, y);
        cmd = rel ? "l" : "L"; // the coordinate pairs that follow are lineto
        break;
      }
      case "L": {
        const x = n() + ox, y = n() + oy;
        p.line(x, y);
        break;
      }
      case "H":
        p.line(n() + (rel ? p.x : 0), p.y);
        break;
      case "V":
        p.line(p.x, n() + (rel ? p.y : 0));
        break;
      case "C": {
        const x1 = n() + ox, y1 = n() + oy, x2 = n() + ox, y2 = n() + oy, x = n() + ox, y = n() + oy;
        p.cubic(x1, y1, x2, y2, x, y);
        nextC = [x2, y2];
        break;
      }
      case "S": {
        const x1 = lastC ? 2 * p.x - lastC[0] : p.x, y1 = lastC ? 2 * p.y - lastC[1] : p.y;
        const x2 = n() + ox, y2 = n() + oy, x = n() + ox, y = n() + oy;
        p.cubic(x1, y1, x2, y2, x, y);
        nextC = [x2, y2];
        break;
      }
      case "Q":
      case "T": {
        let qx, qy;
        if (C === "Q") {
          qx = n() + ox;
          qy = n() + oy;
        } else {
          qx = lastQ ? 2 * p.x - lastQ[0] : p.x;
          qy = lastQ ? 2 * p.y - lastQ[1] : p.y;
        }
        const x = n() + ox, y = n() + oy;
        const x0 = p.x, y0 = p.y;
        p.cubic(x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y);
        nextQ = [qx, qy];
        break;
      }
      case "A": {
        const rx = n(), ry = n(), rot = n();
        const large = flag(), sweep = flag();
        const x = n() + ox, y = n() + oy;
        p.arc(rx, ry, rot, large, sweep, x, y);
        break;
      }
      case "Z":
        p.close();
        break;
      default:
        throw new Error("unknown path command " + cmd);
    }
    lastC = nextC;
    lastQ = nextQ;
  }
}

const KAPPA = 0.5522847498307936; // 4/3 (√2 − 1): four cubic segments approximate a circle

function ellipse(p, cx, cy, rx, ry) {
  p.move(cx + rx, cy);
  p.cubic(cx + rx, cy + KAPPA * ry, cx + KAPPA * rx, cy + ry, cx, cy + ry);
  p.cubic(cx - KAPPA * rx, cy + ry, cx - rx, cy + KAPPA * ry, cx - rx, cy);
  p.cubic(cx - rx, cy - KAPPA * ry, cx - KAPPA * rx, cy - ry, cx, cy - ry);
  p.cubic(cx + KAPPA * rx, cy - ry, cx + rx, cy - KAPPA * ry, cx + rx, cy);
  p.close();
}

function element(p, tag, a, iconName) {
  if (a.fill !== undefined && a.fill !== "none") {
    // only small filled circles the stroke can cover are accepted (stroke half width 1 ≥ radius)
    if (!(tag === "circle" && num(a, "r") <= 1)) throw new Error(`${iconName}: filled <${tag}> is not supported`);
  }
  switch (tag) {
    case "path":
      parsePath(a.d, p);
      break;
    case "circle":
      ellipse(p, num(a, "cx"), num(a, "cy"), num(a, "r"), num(a, "r"));
      break;
    case "ellipse":
      ellipse(p, num(a, "cx"), num(a, "cy"), num(a, "rx"), num(a, "ry"));
      break;
    case "line":
      p.move(num(a, "x1"), num(a, "y1"));
      p.line(num(a, "x2"), num(a, "y2"));
      break;
    case "polyline":
    case "polygon": {
      const v = a.points.trim().split(/[\s,]+/).map(Number);
      p.move(v[0], v[1]);
      for (let k = 2; k + 1 < v.length; k += 2) p.line(v[k], v[k + 1]);
      if (tag === "polygon") p.close();
      break;
    }
    case "rect": {
      const x = num(a, "x"), y = num(a, "y"), w = num(a, "width"), h = num(a, "height");
      let rx = a.rx !== undefined ? num(a, "rx") : a.ry !== undefined ? num(a, "ry") : 0;
      let ry = a.ry !== undefined ? num(a, "ry") : rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      if (rx === 0 || ry === 0) {
        p.move(x, y);
        p.line(x + w, y);
        p.line(x + w, y + h);
        p.line(x, y + h);
        p.close();
        break;
      }
      const kx = KAPPA * rx, ky = KAPPA * ry;
      p.move(x + rx, y);
      p.line(x + w - rx, y);
      p.cubic(x + w - rx + kx, y, x + w, y + ry - ky, x + w, y + ry);
      p.line(x + w, y + h - ry);
      p.cubic(x + w, y + h - ry + ky, x + w - rx + kx, y + h, x + w - rx, y + h);
      p.line(x + rx, y + h);
      p.cubic(x + rx - kx, y + h, x, y + h - ry + ky, x, y + h - ry);
      p.line(x, y + ry);
      p.cubic(x, y + ry - ky, x + rx - kx, y, x + rx, y);
      p.close();
      break;
    }
    default:
      throw new Error(`${iconName}: unsupported element <${tag}>`);
  }
}

// ───────── encoding ─────────
const Q = (c) => {
  const q = Math.round(c * 64) + 1024;
  if (q < 0 || q >= 4096) throw new Error("coordinate out of range: " + c);
  return String.fromCharCode(48 + (q >> 6), 48 + (q & 63));
};

function encode(icon) {
  const p = new Path();
  for (const [tag, a] of icon.elements) element(p, tag, a, icon.name);
  let out = "";
  for (const sub of p.subs) {
    out += "p" + Q(sub.start[0]) + Q(sub.start[1]);
    let last = "";
    for (const s of sub.segs) {
      const c = s[0] === "L" ? "q" : "r";
      if (c !== last) out += c;
      last = c;
      for (let k = 1; k < s.length; k++) out += Q(s[k]);
    }
    if (sub.closed) out += "s";
  }
  return out;
}

const lines = [
  `# Lucide ${pkg.version} (${pkg.name}, ${pkg.license}; full license in LUCIDE-LICENSE.txt). Generated by tools/lapis/gen-ui-icons.mjs. Do not edit.`,
  "# Format: see tools/lapis/gen-ui-icons.mjs. One icon per line `name data`, aliases `alias =name`.",
];
const names = new Set();
let bytes = 0;
for (const icon of icons) {
  let data;
  try {
    data = encode(icon);
  } catch (e) {
    throw new Error(`${icon.name}: ${e.message}`);
  }
  bytes += data.length;
  lines.push(`${icon.name} ${data}`);
  names.add(icon.name);
}
for (const icon of icons) {
  for (const a of icon.aliases) {
    if (names.has(a)) continue;
    names.add(a);
    lines.push(`${a} =${icon.name}`);
  }
}
emit(OUT, lines.join("\n") + "\n", check);
emit(LICENSE_OUT, readFileSync(join(pkgDir, "LICENSE")), check);
console.log(`${OUT}: ${icons.length} icons, ${names.size - icons.length} aliases, ${bytes} bytes of path data (Lucide ${pkg.version})`);
