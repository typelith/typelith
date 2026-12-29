// Decimal strings and the bits of the nearest double: "<f16> <f32> <f64> <text>" per line.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PER_INPUT = 4000;
// 5.3 million rows are too many to run: a file longer than this gives every k-th line, k = ceil(lines / PER_FILE),
// starting with its first. A shorter file is taken whole. About 320,000 rows in all.
const PER_FILE = 32000;
// A decimal of more than this many characters is one of the hard cases: every one is taken.
const LONG = 40;

/** [line number, line] of the sampled lines. The text is the fourth column, after 31 characters of bit patterns. */
const sample = lines => {
  const stride = Math.ceil(lines.length / PER_FILE);
  return lines.flatMap((l, i) => i % stride && l.length - 31 <= LONG ? [] : [[i + 1, l]]);
};
const head = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const rows: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
let checks = 0;
function say(line: string): void { checks++; console.log(line); }
`;
const tail = `console.log("checks " + checks);\n`;
const parse = head + `const view = new DataView(new ArrayBuffer(8));
function hex(n: number): string { return n.toString(16).toUpperCase().padStart(8, "0"); }
for (let i = 0; i < rows.length; i++) {
  const text = rows[i] ?? "";
  const x = Number(text);
  view.setFloat64(0, x);
  let bits = hex(view.getUint32(0)) + hex(view.getUint32(4));
  // parseFloat has to agree with Number.
  if (!Object.is(parseFloat(text), x)) bits += " parseFloat";
  say(i + " " + bits);
}
` + tail;
const print = head + `function show(i: number, x: number): void {
  const out = [String(x), JSON.stringify(x), x.toExponential(), x.toPrecision(17), x.toPrecision(3), x.toExponential(5)];
  if (Math.abs(x) < 1e21) out.push(x.toFixed(0), x.toFixed(7), x.toFixed(20), String(x | 0), String(x >>> 0));
  out.push(String(Math.fround(x)), Object.is(Number(String(x)), x) ? "round" : "LOST");
  if (Object.is(x, -0)) out.push("negative zero");
  say(i + " " + out.join(" "));
}
// The vectors have no negative number: each prints a second time negated.
for (let i = 0; i < rows.length; i++) {
  const x = Number(rows[i] ?? "");
  show(i, x);
  show(i, -x);
}
` + tail;

function row(line, at) {
  const m = /^[0-9A-F]{4} [0-9A-F]{8} ([0-9A-F]{16}) ([-+0-9.eE]+)$/.exec(line);
  if (!m) throw Error(`${at}: not a vector: ${line.slice(0, 80)}`);
  return { bits: m[1], text: m[2] };
}

const input = (id, rows) => ({ id, checks: rows.length, text: rows.map(r => r.text).join("\n"),
  expected: rows.map((r, i) => `${i} ${r.bits}\n`).join("") + `checks ${rows.length}\n` });

/** The official bits, and how the same doubles print (there Node is the reference). `limit` counts inputs per program. */
const programs = inputs => [
  { id: "parse", files: { "main.ts": parse }, inputs },
  { id: "print", files: { "main.ts": print }, inputs: inputs.map(({ id, text, checks }) => ({ id, text, checks: 2 * checks })) },
];

/** Integer boundaries, generated here rather than taken from upstream; Node is the reference for both. */
function integers() {
  const edges = [...new Set([0, 1, 2, 7, 8, 15, 16, 30, 31, 32, 33, 52, 53, 54, 62, 63, 64, 65, 127, 128, 129, 255, 256, 1023, 1024]
    .flatMap(k => { const p = 1n << BigInt(k); return [p - 1n, p, p + 1n, 1n - p, -p, -p - 1n]; }).map(String))];
  const radices = Array.from({ length: 35 }, (_, i) => i + 2);
  const texts = ["", " ", "0", "-0", "+0", "00012", "  42  ", "\t\n7\u00a0\ufeff", "0x1F", "0X1f", "0b101", "0B2", "0o17", "0O8", "-0x1", "+0b1",
    "0x", "1_000", "1n", "1.5", "1e3", "Infinity", "-Infinity", "NaN", "12abc", "abc", "--1", "+-1", "- 1", "9007199254740993",
    "-9223372036854775809", "1".repeat(400), "f".repeat(60), "z".repeat(30), "0.0000001", ".5", "5.", "１２", "\u180e1", "\u20031\u2028"];
  const fractions = 11, badRadices = 6, parseRadices = 6;
  const prelude = `const edges: string[] = ${JSON.stringify(edges)};\nconst texts: string[] = ${JSON.stringify(texts)};
const radices: number[] = ${JSON.stringify(radices)};
function name(e: unknown): string { return e instanceof Error ? e.name : typeof e; }
function show(n: number): string { return Object.is(n, -0) ? "-0" : String(n); }
let checks = 0;
function say(line: string): void { checks++; console.log(line); }
`;
  const program = (id, checks, body) => ({ id: "integers/" + id, checks, files: { "main.ts": prelude + body + tail } });
  return [
    program("bigint-print", edges.length * (radices.length + 1), `for (let i = 0; i < edges.length; i++) {
  const x = BigInt(edges[i] ?? "0");
  for (const r of radices) say(i + " " + r + " " + x.toString(r));
  say(i + " " + String(x) + " " + String(Number(x)) + " " + String(BigInt.asIntN(64, x)) + " " + String(BigInt.asUintN(53, x)));
}
`),
    program("number-print", (edges.length + fractions) * radices.length + 2 * badRadices, `for (let i = 0; i < edges.length; i++) {
  const x = Number(edges[i] ?? "0");
  for (const r of radices) say(i + " " + r + " " + x.toString(r) + " " + (x / 1024).toString(r));
}
const fractions: number[] = [-0, 0.1, -0.5, 1 / 3, Math.PI, 1e21, 1.5e300, 5e-324, -2.2250738585072014e-308, NaN, -Infinity];
for (const x of fractions) for (const r of radices) say(r + " " + x.toString(r));
for (const r of [-1, 0, 1, 37, 1e9, NaN]) {
  try { say("bad " + r + " " + (255).toString(r)); } catch (e) { say("bad " + r + " " + name(e)); }
  try { say("bad " + r + " " + 255n.toString(r)); } catch (e) { say("bad " + r + " " + name(e)); }
}
`),
    program("parse", texts.length * (2 + parseRadices + radices.length), `for (let i = 0; i < texts.length; i++) {
  const s = texts[i] ?? "";
  try { say(i + " big " + String(BigInt(s))); } catch (e) { say(i + " big " + name(e)); }
  say(i + " num " + show(Number(s)) + " " + show(parseFloat(s)) + " " + show(parseInt(s)));
  for (const r of [0, 1, 37, -2, 2.9, 4294967312]) say(i + " int " + r + " " + show(parseInt(s, r)));
  for (const r of radices) say(i + " radix " + r + " " + show(parseInt(s, r)));
}
`),
    program("round-trip", edges.length * radices.length, `for (let i = 0; i < edges.length; i++) {
  const x = BigInt(edges[i] ?? "0");
  for (const r of radices) {
    const s = x.toString(r);
    const n = Number(x).toString(r);
    say(i + " " + r + " " + String(parseInt(s, r)) + " " + String(parseInt(n.toUpperCase(), r)));
  }
}
`),
  ];
}

let account = { source: 0, converted: 0, skipped: {} };
export const accounting = () => account;

export function convert(dir, { limit }) {
  const inputs = [];
  let total = 0, converted = 0;
  const files = readdirSync(dir).filter(f => f.endsWith(".txt")).sort().map(f => {
    const lines = readFileSync(join(dir, f), "utf8").trimEnd().split("\n");
    total += lines.length;
    return [f.slice(0, -4), sample(lines)];
  });
  if (files.length !== 14 || total !== 5299993) throw Error(`${files.length} files, ${total} lines`);
  const sampled = files.reduce((n, [, l]) => n + l.length, 0);
  // A limited run takes the first group of every file, then the second.
  for (let at = 0; inputs.length < limit && files.some(([, l]) => l.length > at); at += PER_INPUT) for (const [f, lines] of files) {
    if (lines.length > at && inputs.length < limit) {
      const part = lines.slice(at, at + PER_INPUT);
      converted += part.length;
      inputs.push(input(`${f}/${at}`, part.map(([n, l]) => row(l, `${f}:${n}`))));
    }
  }
  account = { source: total, converted, skipped: { "not sampled (every k-th line of a long file, long strings all kept)": total - sampled,
    ...(sampled > converted && { "--limit": sampled - converted }) } };
  return [...programs(inputs), ...integers()];
}

/** One vector, or one boundary value, made another: the run still finishes and prints as many lines. */
export function sabotage(program, one) {
  if (one) {
    const [first, ...rest] = one.text.split("\n");
    return { text: [first === "3" ? "5" : "3", ...rest].join("\n") };
  }
  const main = program.files["main.ts"];
  return { files: { "main.ts": main.replace('const edges: string[] = ["0"', 'const edges: string[] = ["3"').replace('const texts: string[] = [""', 'const texts: string[] = ["5"') } };
}

export function selfTest() {
  const got = input("t", [row("3C00 3F800000 3FF0000000000000 1", "t")]);
  if (got.text !== "1" || got.expected !== "0 3FF0000000000000\nchecks 1\n") throw Error("numbers converter");
  let refused = false;
  try { row("3C00 3F800000 3FF0 1", "t"); } catch { refused = true; }
  if (!refused) throw Error("a damaged vector was accepted");
  const taken = sample(Array.from({ length: PER_FILE * 2 + 1 }, (_, i) => String(i)));
  if (sample(["a", "b"]).length !== 2 || taken.length > PER_FILE || taken[1][0] !== 4) throw Error("sampling");
  if (sample(Array.from({ length: PER_FILE * 2 }, (_, i) => "0".repeat(31 + (i === 1 ? LONG + 1 : 1)))).length !== PER_FILE + 1) throw Error("long strings");
  const boundaries = integers();
  if (boundaries.some(p => p.expected !== undefined)) throw Error("integers take Node as their reference");
  if (boundaries.some(p => sabotage(p).files["main.ts"] === p.files["main.ts"])) throw Error("sabotage left a program as it was");
}
