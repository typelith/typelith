// Unicode 17.0.0 official vectors against Intl.Segmenter, String#normalize and the default case mappings.
// "-vec" programs expect what the UCD says; "-node" and "mix" programs expect what Node (ICU 78.3, Unicode 17.0) prints,
// so a difference that is in a "-vec" program only is an ICU tailoring of the standard that V8 and we share or do not.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PER_INPUT = 500, PER_BLOCK = 0x22000, MIX = 400;
const cp = hex => {
  const n = parseInt(hex, 16);
  if (!/^[0-9A-F]{4,6}$/.test(hex) || n > 0x10ffff) throw Error(`not a code point: ${hex}`);
  return n;
};
const text = list => String.fromCodePoint(...list);
const hex = s => [...s].map(c => c.codePointAt(0).toString(16).toUpperCase()).join(".");
const data = line => line.split("#")[0].trim();
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const lines = (dir, file) => readFileSync(join(dir, file), "utf8").split("\n");

/** "÷ 0020 × 0308 ÷" -> the string and its boundaries in UTF-16 indices. */
function breakRow(line) {
  const tokens = data(line).split(/\s+/);
  if (tokens.length % 2 !== 1) throw Error(`not a break vector: ${line.slice(0, 80)}`);
  let s = "";
  const bounds = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i % 2) s += String.fromCodePoint(cp(tokens[i]));
    else if (tokens[i] === "÷") bounds.push(s.length);
    else if (tokens[i] !== "×") throw Error(`not a break mark: ${tokens[i]}`);
  }
  return { s, bounds };
}

// A string is written in the input files as its UTF-16 units in hex, so that newlines and lone surrogates survive.
const enc = s => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join(".");

const HEAD = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const rows: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
function dec(t: string): string {
  let s = "";
  for (const u of t.split(".")) if (u !== "") s += String.fromCharCode(parseInt(u, 16));
  return s;
}
function hex(s: string): string {
  const out: string[] = [];
  for (const c of s) out.push((c.codePointAt(0) ?? 0).toString(16).toUpperCase());
  return out.join(".");
}
`;

/**
 * Row 0 says whether isWordLike is printed; each other row is a string. One line per string: the boundaries, then where
 * containing() says each UTF-16 index (the middle of a surrogate pair too) lies.
 */
const segmentProgram = granularity => HEAD + `const words = (rows[0] ?? "") === "words";
const segmenter = new Intl.Segmenter("en", { granularity: "${granularity}" });
let ran = 0;
for (let i = 1; i < rows.length; i++) {
  ran++;
  try {
  const s = dec(rows[i] ?? "");
  const segments = segmenter.segment(s);
  const out: string[] = [];
  let joined = "";
  for (const seg of segments) {
    out.push(String(seg.index));
    if (words && seg.isWordLike === true) out.push("w");
    joined += seg.segment;
  }
  out.push(String(s.length), "|");
  for (let k = 0; k < s.length; k++) {
    const at = segments.containing(k);
    out.push(at === undefined ? "-" : at.index + "+" + at.segment.length);
  }
  if (joined !== s || segments.containing(s.length) !== undefined || segments.containing(-1) !== undefined) out.push("BROKEN");
  console.log(i + " " + out.join(" "));
  } catch (e) {
    console.log(i + " THREW " + (e instanceof Error ? e.name : typeof e));
  }
}
console.log("checks " + ran);
`;

/** The official boundaries as that line. */
function segmentExpected(rows) {
  const lines = rows.map(({ s, bounds }, i) => {
    const at = [];
    for (let b = 0; b + 1 < bounds.length; b++) for (let k = bounds[b]; k < bounds[b + 1]; k++) at.push(`${bounds[b]}+${bounds[b + 1] - bounds[b]}`);
    return `${i + 1} ${[...bounds, "|", ...at].join(" ")}\n`;
  }).join("");
  return lines + `checks ${rows.length}\n`;
}
const segmentInput = (id, strings, words, expected) => ({ id, checks: strings.length, text: [words ? "words" : "bounds", ...strings.map(enc)].join("\n"), expected });

// Node's ICU splits these with a dictionary and ICU4X is built without one.
const DICTIONARY = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]{2}/u;
const FILES = { grapheme: "GraphemeBreakTest.txt", word: "WordBreakTest.txt", sentence: "SentenceBreakTest.txt" };
// How many data rows the pinned files have. A parser that drops lines would drop them from input and expectation alike.
const ROWS = { grapheme: 766, word: 1944, sentence: 512, normalization: 20034, newerThan17: 68 };
function counted(name, list) {
  const n = list.length ?? list.size;
  if (n !== ROWS[name]) throw Error(`${name}: ${n} rows, the pinned file has ${ROWS[name]}`);
  return list;
}

/** Strings glued from the characters of the vectors, with lone surrogates; the seed is fixed. */
function mixes(vectors) {
  const pool = new Set();
  for (const rows of Object.values(vectors)) for (const r of rows) for (const c of r.s) pool.add(c);
  const chars = [...pool, "\ud800", "\udc00", "\ud83d", "\udc4d", "a", " ", ".", "'", "_", "1", "\r", "\n", "\u200d", "\u0301", "\u1100", "\u1161", "\uac00", "\u30a2", "\u{1F1E9}", "\u{1F3FD}"];
  let seed = 20261224;
  const next = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  const list = [];
  while (list.length < MIX) {
    let s = "";
    for (let k = 2 + next(14); k > 0; k--) s += chars[next(chars.length)];
    if (!DICTIONARY.test(s)) list.push(s);
  }
  return list;
}

function segmentation(vectors, mix) {
  return Object.entries(vectors).map(([granularity, rows]) => {
    const kept = granularity === "word" ? rows.filter(r => !DICTIONARY.test(r.s)) : rows;
    if (kept.length !== rows.length) console.log(`word, Node as reference: ${rows.length - kept.length} vectors left out, dictionary scripts`);
    return { id: granularity, files: { "main.ts": segmentProgram(granularity) }, inputs: [
      ...chunks(rows, PER_INPUT).map((part, n) => segmentInput(`vec${n}`, part.map(r => r.s), false, segmentExpected(part))),
      ...chunks(kept, PER_INPUT).map((part, n) => segmentInput(`node${n}`, part.map(r => r.s), true)),
      segmentInput("mix", mix, true),
    ] };
  });
}

/** NormalizationTest columns c1..c5, and every code point absent from part 1 stays itself in all four forms. */
function normalization(dir) {
  const rows = [], listed = new Set();
  let part = "";
  for (const l of lines(dir, "NormalizationTest.txt")) {
    if (l.startsWith("@")) { part = l.split(" ")[0]; continue; }
    if (!data(l)) continue;
    const c = data(l).split(";").slice(0, 5).map(f => text(f.trim().split(" ").map(cp)));
    if (c.length !== 5) throw Error(`not a normalization vector: ${l.slice(0, 80)}`);
    if (part === "@Part1") listed.add(c[0].codePointAt(0));
    rows.push(c);
  }
  counted("normalization", rows);
  const newer = counted("newerThan17", newerDecompositions(dir));
  const invariants = { id: "normalize", files: { "main.ts": HEAD + `let ran = 0;
for (let i = 0; i < rows.length; i++) {
  ran++;
  try {
  const c = (rows[i] ?? "").split(";");
  const c1 = dec(c[0] ?? ""), c2 = dec(c[1] ?? ""), c3 = dec(c[2] ?? ""), c4 = dec(c[3] ?? ""), c5 = dec(c[4] ?? "");
  let bad = 0;
  for (const s of [c1, c2, c3]) if (s.normalize("NFC") !== c2 || s.normalize("NFD") !== c3) bad++;
  for (const s of [c4, c5]) if (s.normalize("NFC") !== c4 || s.normalize("NFD") !== c5) bad++;
  for (const s of [c1, c2, c3, c4, c5]) if (s.normalize("NFKC") !== c4 || s.normalize("NFKD") !== c5) bad++;
  console.log(i + " " + [c1.normalize(), c1.normalize("NFD"), c1.normalize("NFKC"), c1.normalize("NFKD")].map(hex).join(" ") + " " + bad);
  } catch (e) {
    console.log(i + " THREW " + (e instanceof Error ? e.name : typeof e));
  }
}
console.log("checks " + ran);
` }, inputs: chunks(rows, PER_INPUT * 4).map((group, n) => ({
    id: `vec${n}`, checks: group.length, text: group.map(c => c.map(enc).join(";")).join("\n"),
    expected: group.map((c, i) => `${i} ${[c[1], c[2], c[3], c[4]].map(hex).join(" ")} 0\n`).join("") + `checks ${group.length}\n`,
  })) };
  const rest = { id: "unlisted", files: { "main.ts": HEAD + `const from = Number(rows[0] ?? ""), to = Number(rows[1] ?? "");
const listed = new Set<number>(), newer = new Set<number>();
for (let i = 2; i < rows.length; i++) {
  const row = rows[i] ?? "";
  if (row.startsWith("n")) newer.add(Number(row.slice(1)));
  else listed.add(Number(row));
}
let changed = 0, checked = 0, skipped = 0;
for (let c = from; c < to; c++) {
  if (listed.has(c)) continue;
  const s = String.fromCodePoint(c);
  checked++;
  // Unicode 18.0 gave these a compatibility decomposition: only their canonical forms are the 17.0 ones.
  const late = newer.has(c);
  if (late) skipped++;
  if (s.normalize("NFC") !== s || s.normalize("NFD") !== s || (!late && (s.normalize("NFKC") !== s || s.normalize("NFKD") !== s))) {
    changed++;
    if (changed <= 20) console.log("changed " + c.toString(16));
  }
}
console.log(changed + " changed, " + checked + " checked, " + skipped + " newer than 17.0");
console.log("checks " + checked);
` }, inputs: blocks().map(([from, to]) => ({
    id: from.toString(16), ...unlistedInput(from, to, listed, newer),
  })) };
  return [invariants, rest];
}

function unlistedInput(from, to, listed, newer) {
  const inside = [...listed].filter(c => c >= from && c < to), late = [...newer].filter(c => c >= from && c < to);
  const checks = to - from - inside.length;
  return { checks, expected: `0 changed, ${checks} checked, ${late.length} newer than 17.0\nchecks ${checks}\n`,
    text: [from, to, ...inside, ...late.map(c => "n" + c)].join("\n") };
}

/** Code points that have a decomposition in UnicodeData 18.0 and none in 17.0. */
function newerDecompositions(dir) {
  const decomposed = file => new Set(lines(dir, file).map(l => l.split(";")).filter(f => f.length === 15 && f[5]).map(f => cp(f[0])));
  const old = decomposed("UnicodeData.txt");
  return new Set([...decomposed("UnicodeData-18.txt")].filter(c => !old.has(c)));
}

const blocks = () => Array.from({ length: Math.ceil(0x110000 / PER_BLOCK) }, (_, i) => [i * PER_BLOCK, Math.min((i + 1) * PER_BLOCK, 0x110000)]);

/** Every code point whose default upper or lower case differs: UnicodeData simple mappings, SpecialCasing over them. */
function casing(dir) {
  const map = new Map();
  let simple = 0, unconditional = 0, conditional = 0;
  for (const l of lines(dir, "UnicodeData.txt")) {
    const f = l.split(";");
    if (f.length !== 15 || (!f[12] && !f[13])) continue;
    simple++;
    map.set(cp(f[0]), { up: f[12] ? text([cp(f[12])]) : text([cp(f[0])]), low: f[13] ? text([cp(f[13])]) : text([cp(f[0])]) });
  }
  for (const l of lines(dir, "SpecialCasing.txt")) {
    const f = data(l).split(";").map(x => x.trim());
    // A fifth field is a condition (language or context): not part of the default mappings.
    if (f.length < 4) continue;
    if (f[4]) { conditional++; continue; }
    unconditional++;
    map.set(cp(f[0]), { low: text(f[1].split(" ").map(cp)), up: text(f[3].split(" ").map(cp)) });
  }
  tally.source += simple + unconditional + conditional;
  tally.converted += map.size;
  tally.skipped["SpecialCasing conditional entry (not a default mapping)"] = conditional;
  tally.skipped["UnicodeData simple mapping replaced by SpecialCasing"] = simple + unconditional - map.size;
  return { id: "case", files: { "main.ts": HEAD + `const from = Number(rows[0] ?? ""), to = Number(rows[1] ?? "");
let ran = 0;
for (let c = from; c < to; c++) {
  ran++;
  try {
  const s = String.fromCodePoint(c);
  const up = s.toUpperCase(), low = s.toLowerCase();
  if (up !== s || low !== s) console.log(c.toString(16).toUpperCase() + " " + hex(up) + " " + hex(low));
  } catch (e) {
    console.log(c.toString(16).toUpperCase() + " THREW " + (e instanceof Error ? e.name : typeof e));
  }
}
console.log("checks " + ran);
` }, inputs: blocks().map(([from, to]) => ({
    id: from.toString(16), text: `${from}\n${to}`,
    expected: [...map].filter(([c, m]) => c >= from && c < to && (m.up !== text([c]) || m.low !== text([c])))
      .sort((a, b) => a[0] - b[0]).map(([c, m]) => `${c.toString(16).toUpperCase()} ${hex(m.up)} ${hex(m.low)}\n`).join("") + `checks ${to - from}\n`, checks: to - from,
  })) };
}

/** Every form and case mapping of the mixed strings, and of the contexts the conditional mappings name; Node is the reference. */
function forms(mix) {
  const contexts = ["\u0391\u03a3", "\u03a3", "\u0391\u03a3.", "\u0391\u03a3'\u0392", "\u{1D400}\u03a3", "\u0391\u{1D400}\u03a3\u{E0100}", "I\u0307", "I\u0300", "i\u0307\u0301", "\u0130", "J\u0303", "\u00cc\u00cd\u0128"];
  return { id: "forms", files: { "main.ts": HEAD + `let ran = 0;
for (let i = 0; i < rows.length; i++) {
  ran++;
  try {
  const s = dec(rows[i] ?? "");
  console.log(i + " " + [s.normalize(), s.normalize("NFD"), s.normalize("NFKC"), s.normalize("NFKD"), s.toUpperCase(), s.toLowerCase(), s.toLocaleUpperCase("tr"), s.toLocaleLowerCase("tr"), s.toLocaleUpperCase("az"), s.toLocaleLowerCase("lt"), s.toLocaleUpperCase("lt"), s.toLocaleUpperCase("el")].map(hex).join(" "));
  } catch (e) {
    console.log(i + " THREW " + (e instanceof Error ? e.name : typeof e));
  }
}
console.log("checks " + ran);
` }, inputs: [{ id: "mix", checks: contexts.length + mix.length, text: [...contexts, ...mix].map(enc).join("\n") }] };
}

// One unit is a data row of the source: a break or normalization vector, a case mapping entry. The mixed strings, the
// unlisted code points and the whole-code-space walk of `case` are generated and not counted here.
let tally;
export const accounting = () => tally;

export function convert(dir) {
  tally = { source: 0, converted: 0, skipped: {} };
  const vectors = Object.fromEntries(Object.entries(FILES).map(([g, file]) => [g, counted(g, lines(dir, file).filter(l => data(l)).map(breakRow))]));
  const vectorRows = Object.values(vectors).reduce((n, v) => n + v.length, ROWS.normalization);
  tally.source += vectorRows;
  tally.converted += vectorRows;
  const mix = mixes(vectors);
  return [...segmentation(vectors, mix), ...normalization(dir), casing(dir), forms(mix)];
}

export function selfTest() {
  const row = breakRow("÷ 1F600 × 0308 ÷ 0061 ÷ # x");
  if (row.bounds.join() !== "0,3,4" || segmentExpected([row]) !== "1 0 3 4 | 0+3 0+3 0+3 3+1\nchecks 1\n") throw Error("unicode converter: boundaries");
  for (const bad of ["÷ 0020", "÷ XYZ ÷", "÷ 0020 ? "]) {
    let refused = false;
    try { breakRow(bad); } catch { refused = true; }
    if (!refused) throw Error(`a damaged vector was accepted: ${bad}`);
  }
  if (hex("a\u{1F600}") !== "61.1F600" || enc("\u{1F600}\n\ud800") !== "d83d.de00.a.d800") throw Error("unicode converter: text");
}

/** One check made wrong, with the program still running to its end and printing the same number of checks. */
export function sabotage(program, input) {
  const rows = input.text.split("\n");
  if (program.id === "case") {
    const main = program.files["main.ts"], broken = main.replace("hex(low))", "hex(c === 65 ? up : low))");
    if (broken === main) throw Error("case: nothing to sabotage");
    return { files: { "main.ts": broken } };
  }
  // The first code point of the block, said to be newer than 17.0 although it is not: the count of those is then wrong.
  if (program.id === "unlisted") return { text: [...rows, "n" + rows[0]].join("\n") };
  if (program.id === "normalize") rows[0] = rows[0].replace(";", ".61;");
  else rows[program.id === "forms" ? 0 : 1] += ".61";
  return { text: rows.join("\n") };
}
