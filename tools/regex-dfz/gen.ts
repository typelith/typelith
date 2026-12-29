// RegExp differential generator: one deterministic, seeded program that runs on Node 26 (type stripping)
// and as lith-compiled dev and release binaries. `node tools/dfz.mjs --domain regex` compares their output with Node.
// The triple i (pattern, flags, input) depends only on SEED and i, so any index range [RX_FROM, RX_TO) reproduces it.
// Output line per triple: `<i> <JSON [pattern, flags, input]> => <JSON result>`.
// tools/dfz.mjs swaps the import below to node:process for the Node copy.
import * as process from "lith:process";

const SEED = 0x52454758;
let state = 1;
function reseed(i: number): void {
  state = (SEED ^ Math.imul(i + 1, 0x9e3779b1)) | 0;
}
function rnd(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function int(n: number): number {
  return Math.floor(rnd() * n);
}
function pick(a: string[]): string {
  return a[int(a.length)] ?? "";
}
function chance(p: number): boolean {
  return rnd() < p;
}

const LIT: string[] = ["a", "b", "c", "k", "s", "S", "K", "x", "y", "z", "0", "1", "_", "-", " ", "\\t", "\\n",
  "ſ", "K", "ß", "ẞ", "σ", "Σ", "ς", "ı", "İ", "ᾀ", "ᾈ", "ꭰ", "Ꭰ",
  "\u{1f600}", "\u{10428}", "\\u0073", "\\x41", "\\u{1f600}", "\\uD83D", "\\uDE00", "\\cJ", "\\0", "\\.", "\\$", "."];
const ESC: string[] = ["\\w", "\\W", "\\d", "\\D", "\\s", "\\S", "\\b", "\\B"];
const CLS: string[] = ["[a-z]", "[^a-c]", "[A-Z0-9]", "[\\w-]", "[^\\W]", "[\\b]", "[ſk]", "[ß-Ͽ]", "[\\uD83D\\uDE00]", "[^\\s]", "[]", "[^]"];
const PROP: string[] = ["\\p{L}", "\\p{Ll}", "\\p{Lu}", "\\P{Ll}", "\\p{ASCII}", "\\p{Script=Greek}", "\\p{Nd}", "\\p{Cs}", "\\p{Any}"];
const VSET: string[] = ["[[a-z]--[aeiou]]", "[\\p{Ll}--[a-z]]", "[[a-z]&&[^a-c]]", "[\\p{L}&&\\p{ASCII}]", "[\\q{ss|ß}]", "[\\q{ab|a}--\\q{a}]",
  "[[^a]--[b]]", "[\\p{RGI_Emoji}]", "[\\p{ASCII}--[0-9]]", "[a[^b]]", "[^[a-z]--[aeiou]]"];
const QUANT: string[] = ["*", "+", "?", "*?", "+?", "??", "{2}", "{0,2}", "{1,3}", "{1,2}?", "{0,}"];
const NAMES: string[] = ["a", "b", "n"];
const FLAGSETS: string[] = ["", "g", "i", "gi", "m", "s", "y", "gy", "u", "gu", "iu", "giu", "v", "gv", "iv", "giv", "dgu", "gimsu", "uy", "vy", "dgimsuy", "dgimsvy"];
const INCH: string[] = ["a", "b", "c", "k", "K", "s", "S", "x", "y", "z", "0", "1", "_", "-", " ", "\t", "\n", "\r",
  "ſ", "K", "ß", "ẞ", "σ", "Σ", "ς", "ı", "İ", "ᾀ", "ᾈ", "ꭰ", "Ꭰ",
  "\u{1f600}", "\u{10428}", "\ud83d", "\ude00", "\u0008", " "];

function atom(depth: number, v: boolean, groups: number[], names: string[]): string {
  const r = int(100);
  if (r < 30) return pick(LIT);
  if (r < 42) return pick(ESC);
  if (r < 52) return v && chance(0.5) ? pick(VSET) : pick(CLS);
  if (r < 58) return pick(PROP);
  if (depth < 3 && r < 82) {
    const g = int(9);
    const body = seq(depth + 1, v, groups, names);
    if (g === 0) { groups[0] = (groups[0] ?? 0) + 1; return "(" + body + ")"; }
    if (g === 1) {
      const n = pick(NAMES);
      groups[0] = (groups[0] ?? 0) + 1;
      names.push(n);
      return "(?<" + n + ">" + body + ")";
    }
    if (g === 2) return "(?:" + body + ")";
    if (g === 3) return "(?=" + body + ")";
    if (g === 4) return "(?!" + body + ")";
    if (g === 5) return "(?<=" + body + ")";
    if (g === 6) return "(?<!" + body + ")";
    if (g === 7) return "(?i:" + body + ")";
    return "(?-i:" + body + ")";
  }
  if (r < 90) {
    const n = groups[0] ?? 0;
    if (n > 0 && chance(0.6)) return "\\" + String(1 + int(n));
    if (names.length > 0) return "\\k<" + pick(names) + ">";
    return "\\1";
  }
  if (r < 95) return pick(["^", "$"]);
  return pick(LIT);
}
function seq(depth: number, v: boolean, groups: number[], names: string[]): string {
  let s = "";
  const n = 1 + int(3);
  for (let k = 0; k < n; k++) {
    let a = atom(depth, v, groups, names);
    if (chance(0.3)) a += pick(QUANT);
    s += a;
  }
  if (depth < 2 && chance(0.2)) s += "|" + seq(depth + 1, v, groups, names);
  return s;
}
function input(): string {
  let s = "";
  const n = int(9);
  for (let k = 0; k < n; k++) s += pick(INCH);
  return s;
}

function showMatch(m: RegExpExecArray | null): unknown {
  if (m === null) return null;
  const out: unknown[] = [[...m], m.index];
  if (m.groups !== undefined) out.push(m.groups);
  const ind = (m as unknown as { indices?: (readonly [number, number] | undefined)[] & { groups?: Record<string, unknown> } }).indices;
  if (ind !== undefined) out.push([...ind], ind.groups ?? null);
  return out;
}
function attempt(f: () => unknown): unknown {
  try {
    return f();
  } catch (e) {
    return "!" + (e as Error).name;
  }
}

function triple(i: number): void {
  reseed(i);
  const flags = pick(FLAGSETS);
  const v = flags.includes("v");
  const groups: number[] = [0];
  const names: string[] = [];
  const pattern = seq(0, v, groups, names);
  const s = input();
  const last = int(4);
  let res: unknown;
  let re: RegExp | null = null;
  try {
    re = new RegExp(pattern, flags);
  } catch (e) {
    res = "!" + (e as Error).name;
  }
  if (re !== null) {
    const r = re;
    const out: unknown[] = [r.source, r.flags];
    r.lastIndex = last;
    out.push(attempt(() => showMatch(r.exec(s))), r.lastIndex);
    r.lastIndex = 0;
    out.push(attempt(() => r.test(s)), r.lastIndex);
    r.lastIndex = 0;
    out.push(attempt(() => s.match(r)));
    r.lastIndex = 0;
    if (r.global) {
      out.push(attempt(() => {
        const all: unknown[] = [];
        for (const m of s.matchAll(r)) all.push(showMatch(m));
        return all;
      }));
    }
    r.lastIndex = 0;
    out.push(attempt(() => s.replace(r, "[$&]")));
    r.lastIndex = 0;
    out.push(attempt(() => s.split(r)));
    res = out;
  }
  console.log(String(i) + " " + JSON.stringify([pattern, flags, s]) + " => " + JSON.stringify(res));
}

const from = Number(process.env["RX_FROM"] ?? "0");
const to = Number(process.env["RX_TO"] ?? "25000");
for (let i = from; i < to; i++) triple(i);
