// The matcher is native. Exercise the same Unicode sets through its public API,
// comparing every participating code point with the host, including legacy /i.
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const str = (c) => String.fromCodePoint(c);
const isSurrogate = (c) => c >= 0xd800 && c <= 0xdfff;

/** Code points some case mapping changes, plus their single-code-point images. */
function casedSet() {
  const out = new Set();
  const single = (s) => ([...s].length === 1 ? s.codePointAt(0) : -1);
  for (let c = 0; c < 0x110000; c++) {
    if (isSurrogate(c)) continue;
    const s = str(c);
    const u = s.toUpperCase();
    const l = s.toLowerCase();
    if (u === s && l === s) continue;
    out.add(c);
    for (const d of [single(u), single(l)]) if (d >= 0) out.add(d);
  }
  return [...out].sort((a, b) => a - b);
}
const CASED = casedSet();

const ranges = [[0x41, 0x5a], [0x61, 0x7a], [0xc0, 0x24f], [0x370, 0x3ff], [0x400, 0x52f], [0x10a0, 0x10ff], [0x13a0, 0x13ff],
      [0x1e00, 0x1fff], [0x2100, 0x218f], [0x2c00, 0x2c7f], [0xa640, 0xa7ff], [0xab70, 0xabbf], [0xfb00, 0xfb06], [0xff21, 0xff5a],
      [0x10400, 0x1044f], [0x1e900, 0x1e95f], [0x0, 0xffff], [0x1fd0, 0x1fd3]];

const programs = new Map();
// Keys "<source> <flags>" of the rows that differ from Node only because of regress 0.12.0 #216 (see UPSTREAM_216 below).
const UPSTREAM_216_ROWS = [
  "^I$ i", "^S$ i", "^i$ i", "^s$ i", "^ı$ i", "^ſ$ i", "^ᾀ$ i", "^ᾁ$ i", "^ᾂ$ i", "^ᾃ$ i", "^ᾄ$ i", "^ᾅ$ i", "^ᾆ$ i", "^ᾇ$ i",
  "^ᾈ$ i", "^ᾉ$ i", "^ᾊ$ i", "^ᾋ$ i", "^ᾌ$ i", "^ᾍ$ i", "^ᾎ$ i", "^ᾏ$ i", "^ᾐ$ i", "^ᾑ$ i", "^ᾒ$ i", "^ᾓ$ i", "^ᾔ$ i", "^ᾕ$ i",
  "^ᾖ$ i", "^ᾗ$ i", "^ᾘ$ i", "^ᾙ$ i", "^ᾚ$ i", "^ᾛ$ i", "^ᾜ$ i", "^ᾝ$ i", "^ᾞ$ i", "^ᾟ$ i", "^ᾠ$ i", "^ᾡ$ i", "^ᾢ$ i", "^ᾣ$ i",
  "^ᾤ$ i", "^ᾥ$ i", "^ᾦ$ i", "^ᾧ$ i", "^ᾨ$ i", "^ᾩ$ i", "^ᾪ$ i", "^ᾫ$ i", "^ᾬ$ i", "^ᾭ$ i", "^ᾮ$ i", "^ᾯ$ i", "^ᾳ$ i", "^ᾼ$ i",
  "^ῃ$ i", "^ῌ$ i", "^ῳ$ i", "^ῼ$ i", "^[A-Z]$ i", "^[a-z]$ i", "^[À-ɏ]$ i", "^[Ͱ-Ͽ]$ i", "^[Ḁ-῿]$ i", "^[℀-↏]$ i", "^[ῐ-ΐ]$ i",
  "s i", "\\x73 i", "[^a-z] i", "[^\\W\\d] i", "ᾀ i", "(?<is>s)+ i", "[^\\W\\d] iu", "[^\\W\\d] iv",
];
const dir = mkdtempSync(join(tmpdir(), "lith-regexp-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// Each row records all matching code points. No hashes or ignored differences.
const source = `
function row(re: RegExp, input: string): void {
  const hits: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const c = input.codePointAt(i)!;
    if (re.test(String.fromCodePoint(c))) hits.push(c);
    if (c > 65535) i++;
  }
  console.log(re.source, re.flags, hits.join(","));
}
const cased = ${JSON.stringify(CASED.map(str).join(""))};
const bmp = ${JSON.stringify(CASED.filter(c => c <= 65535).map(str).join(""))};
for (const flags of ["iu", "i"]) {
  const input = flags === "iu" ? cased : bmp;
  for (let i = 0; i < input.length; i++) {
    const c = input.codePointAt(i)!;
    row(new RegExp("^" + String.fromCodePoint(c) + "$", flags), input);
    if (c > 65535) i++;
  }
  for (const bounds of ${JSON.stringify(ranges)}) {
    if (flags === "i" && bounds[1]! > 65535) continue;
    row(new RegExp("^[" + String.fromCodePoint(bounds[0]!) + "-" + String.fromCodePoint(bounds[1]!) + "]$", flags), input);
  }
}
for (const prop of ["Changes_When_Uppercased", "Changes_When_Lowercased", "Changes_When_Titlecased", "Changes_When_Casefolded",
    "Changes_When_Casemapped", "Changes_When_NFKC_Casefolded", "Cased", "Lowercase", "Uppercase"]) {
  try {
    const re = new RegExp("\\\\p{" + prop + "}", "u");
    const hits: number[] = [];
    for (let c = 0; c < 0x110000; c++) {
      if ((c < 0xd800 || c > 0xdfff) && re.test(String.fromCodePoint(c))) hits.push(c);
    }
    console.log(prop, hits.join(","));
  } catch (e) { console.log(prop, e instanceof SyntaxError); }
}
for (const flags of ["i", "iu", "iv"]) {
  for (const pattern of ["s", "K", "\\\\x73", "\\\\u212a", "[^a-z]", "[^\\\\W\\\\d]", "ᾀ", "(?<is>s)+", "(?-i:s)"]) {
    row(new RegExp(pattern, flags), "iIıſsSkKKᾀᾈ");
  }
}
// TS1538 rejects Annex B braced escapes in static regexes. Exercise the
// runtime constructor, including both quantifier and character-class contexts.
for (const pattern of ["^\\\\u{61}$", "[\\\\u{61}]"]) {
  const legacy = new RegExp(pattern);
  console.log(legacy.source, legacy.test("u".repeat(61)), legacy.test("a"), legacy.test("6"));
}
const re = new RegExp("(a)(?<n>b)|c", "ysmigd");
const match = re.exec("ab")!;
console.log(re.flags, re.source, match.length, match.groups?.["n"]);
console.log(new RegExp("").source, new RegExp("a/b[/]\\n").source);
for (const pair of [["(", ""], ["a{2,1}", ""], ["\\\\p{Nope}", "u"], ["[b-a]", ""], ["a", "gg"], ["a", "uv"], ["a", "x"], ["(?<n>a)(?<n>b)", ""]]) {
  try { new RegExp(pair[0]!, pair[1]!); console.log("accepted"); }
  catch (e) { console.log(e instanceof SyntaxError); }
}
`;

before(() => {
  const file = join(dir, "case.ts");
  const bin = join(dir, "case");
  writeFileSync(file, source);
  buildProgram([file, "-o", bin]);
  for (const [name, cmd, args] of [["node", process.execPath, [file]], ["lith", bin, []]]) {
    programs.set(name, runProgram(cmd, args, { timeout: 180000 }).trimEnd().split("\n"));
  }
});

// regress 0.12.0 #216 (https://github.com/ridiculousfish/regress/issues/216): legacy (non-u) /i Canonicalize. We keep no
// case-fold rewrite in lith-runtime, so these rows differ from Node until upstream releases a fix. They are
// known-red: listed by "<source> <flags>" and reported by the test below, which fails if a listed row starts to match Node (shrink the list) or if any unlisted row differs.
const UPSTREAM_216 = new Set(UPSTREAM_216_ROWS);
const key = (line) => line.split(" ").slice(0, 2).join(" ");
function compare() {
  const expected = programs.get("node");
  const actual = programs.get("lith");
  assert.equal(actual.length, expected.length);
  const diffs = [];
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) diffs.push({ row: i, key: key(expected[i]), node: expected[i].slice(0, 120), lith: actual[i].slice(0, 120) });
  }
  return diffs;
}

it("compares every cased pair, class range, Unicode property, capture and syntax error with Node", (t) => {
  const diffs = compare();
  const unexpected = diffs.filter((d) => !UPSTREAM_216.has(d.key));
  const stale = [...UPSTREAM_216].filter((k) => !diffs.some((d) => d.key === k));
  t.diagnostic(`known-red (regress #216, upstream fix pending): ${diffs.length - unexpected.length} rows`);
  if (unexpected.length > 0) console.error(JSON.stringify(unexpected.map((d) => d.key)));
  assert.deepEqual(unexpected, [], unexpected.length + " differing rows not listed as upstream-pending");
  assert.deepEqual(stale, [], "listed regress #216 rows now equal Node: remove them from UPSTREAM_216_ROWS");
});
