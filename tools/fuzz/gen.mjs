// fuzz-mir generator core: seeded random source, shared small generators (numeric / string / conditional expressions) and program assembly.
// Each snippet family is a function (G) => { lines, async?, decls? }; a snippet runs in its own function fN and main calls them one by one catching unexpected exceptions,
// so one failing snippet does not swallow the output of later ones (an unexpected exception prints `fN threw <kind>`, compared line by line with the Node oracle).
// Generated programs must be TS that is type correct, inside the subset and deterministic for Node; failing that is a generator defect (gen-bug), not a finding.
import { basicSnippets } from "./snip-basic.mjs";
import { flowSnippets } from "./snip-flow.mjs";
import { dataSnippets } from "./snip-data.mjs";
import { objSnippets } from "./snip-obj.mjs";
import { optSnippets } from "./snip-opt.mjs";
import { miscSnippets } from "./snip-misc.mjs";
import { orderSnippets } from "./snip-order.mjs";
import { shapeSnippets } from "./snip-shape.mjs";
import { dictSnippets } from "./snip-dict.mjs";
import { flowinSnippets } from "./snip-flowin.mjs";
import { regexSnippets } from "./snip-regex.mjs";
import { sharedSnippets } from "./snip-shared.mjs";
import { recentSnippets } from "./snip-recent.mjs";

export function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const NUMS = ["0", "1", "2", "3", "7", "255", "-4", "0.5", "2.5", "1e3", "2147483647", "4294967296", "-2147483648", "9007199254740993", "NaN"];
const EDGE = ["2147483647", "2147483648", "-2147483648", "-2147483649", "4294967295", "4294967296", "-0", "0", "-1", "1", "NaN", "Infinity", "-Infinity",
  "0.5", "-0.5", "1.5", "-2.5", "1e21", "1e-7", "9007199254740992", "9007199254740993", "65535", "65536", "0x7fffffff", "0x80000000", "0.1", "3", "-7"];
const STRS = ["", "a", "ab", "héllo", "x y", "0", "😀", "ß", "İ", "aé😀b", "ÿ", "-0", "  pad ", "a,b", "\ud83d"];

/** Shared context: random source and small generators. fresh(p) gives identifiers unique within the snippet. */
export function context(seed) {
  const r = rng(seed);
  const ri = (n) => Math.floor(r() * n);
  const pick = (xs) => xs[ri(xs.length)];
  const chance = (p) => r() < p;
  let uid = 0;
  const G = {
    r, ri, pick, chance,
    fresh: (p) => `${p}${uid++}`,
    num: () => pick(NUMS),
    edge: () => pick(EDGE),
    smallInt: () => 1 + ri(12),
    strLit: () => JSON.stringify(pick(STRS)),
    /** Numeric expression with leaves from vars and boundary constants; only IEEE-exact operations (no transcendental functions or non-integer powers, to avoid libm differences). */
    numExpr(vars, depth = 2) {
      if (depth <= 0 || chance(0.3)) return G.wrap(vars.length && chance(0.6) ? pick(vars) : (chance(0.5) ? G.edge() : String(ri(10))));
      const a = G.numExpr(vars, depth - 1), b = G.numExpr(vars, depth - 1);
      switch (ri(14)) {
        case 0: return `(${a} + ${b})`;
        case 1: return `(${a} - ${b})`;
        case 2: return `(${a} * ${b})`;
        case 3: return `(${a} / ${b})`;
        case 4: return `(${a} % ${b})`;
        case 5: return `(${a} | ${b})`;
        case 6: return `(${a} >>> ${pick(["0", "1", "31", "32", b])})`;
        case 7: { const s = pick(["1", "16", "31", "33", b]); return `(${a} << ${s === b ? `+(${b})` : s})`; } // +(...) keeps `<< (… > …)` from hitting TS's generic argument ambiguity (TS1005)
        case 8: return `(${a} >> ${pick(["1", "31", b])})`;
        case 9: return `Math.imul(${a}, ${b})`;
        case 10: return `Math.${pick(["trunc", "floor", "ceil", "round", "abs", "sign", "fround"])}(${a})`;
        case 11: return `Math.${pick(["min", "max"])}(${a}, ${b})`;
        case 12: return `(${a} ${pick([">=", ">"])} ${b} ? ${a} : ${b})`; // not <: TS would parse `y < (… > …)` as type arguments
        default: return `(${pick(["-", "~", "+"])} ${a})`;
      }
    },
    /** Sometimes passes a value through the module-level shared helpers (PRELUDE) and back: different snippets call one function with different types, so release's closed-world analysis sees combinations across the whole program. */
    wrap(e, ty = "number") {
      if (!chance(0.15)) return e;
      // not `P_id<T>(e)`: after `<<` / `<` TS parses it wrongly (TS1005)
      return pick([`P_id(${e})`, `new P_Cell<${ty}>(${e}).get()`, `P_via(() => ${e})`, `P_pass([${e}])[0]!`]);
    },
  };
  return G;
}

/** Prints a number "clearly": -0 is told apart from 0. */
export const SHOW_NUM = `function sh(x: number): string { return Object.is(x, -0) ? "-0" : String(x); }`;
/** Helpers shared by the whole program: snippets (and the shared family) call them with various types. */
export const PRELUDE = [
  `function P_id<T>(x: T): T { return x; }`,
  `function P_via<T>(f: () => T): T { return f(); }`,
  `function P_pass<T>(xs: T[]): T[] { return xs.slice(); }`,
  `abstract class P_Base { abstract tag(): string; }`,
  `class P_Cell<T> extends P_Base { v: T; n = 0; constructor(v: T) { super(); this.v = v; } get(): T { this.n++; return this.v; } set(v: T): this { this.v = v; return this; } tag(): string { return "C(" + P_show(this.v) + ")"; } }`,
  `function P_show(x: unknown): string { return typeof x === "number" ? (Object.is(x, -0) ? "-0" : String(x)) : typeof x === "string" ? JSON.stringify(x) : Array.isArray(x) ? "[" + x.map(P_show).join(",") + "]" : x instanceof P_Base ? x.tag() : String(x); }`,
  `const P_reg: ((x: number) => number | string)[] = [];`,
  `function P_poly(o: { k: number } | number[] | string | null | P_Cell<number>): string { if (o === null) return "nul"; if (typeof o === "string") return "s" + o.length; if (Array.isArray(o)) return "a" + o.length; if (o instanceof P_Cell) return "c" + o.get(); return "k" + o.k; }`,
];
export const TAG_ERR = `function tg(e: unknown): string { return e instanceof TypeError ? "TE" : e instanceof RangeError ? "RE" : e instanceof SyntaxError ? "SE" : e instanceof Error ? "E:" + e.message : "V:" + String(e); }`;

const FAMILIES = { ...basicSnippets, ...flowSnippets, ...dataSnippets, ...objSnippets, ...optSnippets, ...miscSnippets, ...orderSnippets, ...shapeSnippets, ...dictSnippets, ...flowinSnippets, ...regexSnippets, ...sharedSnippets, ...recentSnippets };
// the older snippet families weigh less: they are "tame", the new families cover combined interactions.
const WEIGHTS = { union: 1, tryfinally: 1, closure: 1, arrays: 1, intloop: 1, classes: 1, control: 1, lie: 2 };

/** The snippet list of a program: [{ name, kind, decls, fn, call }]; minimization removes snippets first, then lines. */
export function generateParts(seed, only) {
  const G = context(seed);
  const kinds = only ? only.split(",") : Object.keys(FAMILIES);
  const bag = kinds.flatMap((k) => Array(WEIGHTS[k] ?? 3).fill(k));
  const count = 4 + G.ri(6);
  const parts = [];
  for (let i = 0; i < count; i++) {
    const kind = G.pick(bag);
    const s = FAMILIES[kind](G);
    const name = `f${i}`;
    const sub = (l) => l.replaceAll("$NAME", `${name}:${kind}`);
    parts.push({
      name, kind, decls: (s.decls ?? []).map(sub),
      fn: [`${s.async ? "async " : ""}function ${name}(): ${s.async ? "Promise<void>" : "void"} {`, ...s.lines.map(sub), `}`],
      call: `  try { ${s.async ? "await " : ""}${name}(); } catch (e) { console.log("${name} threw " + tg(e)); }`,
    });
  }
  return parts;
}
export function assemble(parts) {
  const seen = new Set(); // keep one copy of each import (several snippets may use one module)
  const decls = parts.flatMap((p) => p.decls).filter((l) => !l.startsWith("import ") || (!seen.has(l) && seen.add(l)));
  return [SHOW_NUM, TAG_ERR, ...PRELUDE, ...decls, "", ...parts.flatMap((p) => [...p.fn, ""]),
    "async function main(): Promise<void> {", ...parts.map((p) => p.call), "}", "main();", ""].join("\n");
}
export const generate = (seed, only) => assemble(generateParts(seed, only));
