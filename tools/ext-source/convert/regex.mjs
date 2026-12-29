// rust-lang/regex testdata (TOML) and the emoji-test-regex-pattern JavaScript patterns, run as JS RegExp programs.
// Rust is leftmost-first with its own syntax, so its `matches` are never the expectation: Node's output is. The converter
// only counts where Node agrees with upstream. One line per (case, flag set): every operation's result as JSON.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const FLAG_SETS = ["", "i", "m", "s", "u", "v", "iu", "iv"];
const PER_PROGRAM = 100;
const PER_INPUT = 100;

/** Only what these files write; anything else is an error. */
export function parseToml(text, at = "toml") {
  let i = 0;
  const tests = [];
  let table = null;
  const fail = why => { throw Error(`${at}:${text.slice(0, i).split("\n").length}: ${why}: ${JSON.stringify(text.slice(i, i + 30))}`); };
  const take = re => { re.lastIndex = i; const m = re.exec(text); if (m) i = re.lastIndex; return m; };
  const blank = () => take(/(?:[ \t\r\n]|#[^\n]*)*/y);
  const endOfLine = () => { if (!take(/[ \t]*(?:#[^\n]*)?(?:\r?\n|$)/y)) fail("expected end of line"); };
  const unquote = body => body.replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[\s\S])/g, (_, e) => {
    if (e.length > 1) return String.fromCodePoint(parseInt(e.slice(1), 16));
    const c = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" }[e];
    if (c === undefined) fail(`unknown escape \\${e}`);
    return c;
  });
  function value() {
    let m;
    if ((m = take(/'''(?:\r?\n)?([\s\S]*?)'''/y))) return m[1];
    if ((m = take(/"""(?:\r?\n)?((?:\\[\s\S]|[\s\S])*?)"""/y))) {
      if (/\\[ \t]*\r?\n/.test(m[1])) fail("line continuation");
      return unquote(m[1]);
    }
    if ((m = take(/'([^'\n]*)'/y))) return m[1];
    if ((m = take(/"((?:\\.|[^"\\\n])*)"/y))) return unquote(m[1]);
    if ((m = take(/-?\d+/y))) return Number(m[0]);
    if ((m = take(/true|false/y))) return m[0] === "true";
    if (take(/\[/y)) {
      const list = [];
      for (;;) {
        blank();
        if (take(/\]/y)) return list;
        list.push(value());
        blank();
        if (!take(/,/y)) { if (!take(/\]/y)) fail("expected , or ]"); return list; }
      }
    }
    if (take(/\{/y)) {
      const obj = {};
      for (;;) {
        blank();
        if (take(/\}/y)) return obj;
        const key = take(/([A-Za-z0-9_-]+)[ \t]*=[ \t]*/y) ?? fail("expected a key");
        obj[key[1]] = value();
        blank();
        if (!take(/,/y)) { if (!take(/\}/y)) fail("expected , or }"); return obj; }
      }
    }
    return fail("unknown value");
  }
  for (;;) {
    blank();
    if (i >= text.length) return tests;
    if (take(/\[\[test\]\]/y)) { tests.push(table = {}); endOfLine(); continue; }
    const key = take(/([A-Za-z0-9_-]+)[ \t]*=[ \t]*/y) ?? fail("expected key or [[test]]");
    if (!table || Object.hasOwn(table, key[1])) fail("key outside a table or repeated");
    table[key[1]] = value();
    endOfLine();
  }
}

class Skip extends Error {}
const skip = why => { throw new Skip(why); };
const compiles = (p, f) => { try { new RegExp(p, f); return true; } catch { return false; } };

/** Rust syntax to JS syntax: { pattern, flags }. Throws Skip with the reason when there is no rewrite. */
export function translate(source) {
  let p = source, flags = "";
  let lead;
  while ((lead = /^\(\?([A-Za-z]*)(?:-([A-Za-z]+))?\)/.exec(p))) {
    const [all, on, off = ""] = lead;
    if (/[^imsu]/.test(on) || /[^u]/.test(off)) skip(`inline flags ${all}`);
    for (const f of on) if (f !== "u" && !flags.includes(f)) flags += f;
    p = p.slice(all.length);
  }
  let out = "", depth = 0;
  for (let i = 0; i < p.length;) {
    const rest = p.slice(i);
    let m;
    if (rest[0] === "\\") {
      if ((m = /^\\[xuU]\{([0-9A-Fa-f]+)\}/.exec(rest))) out += `\\u{${m[1]}}`;
      else if ((m = /^\\([pP])([A-Za-z])/.exec(rest))) out += `\\${m[1]}{${m[2]}}`;
      else if ((m = /^\\([pP])\{([^}]*)\}/.exec(rest))) {
        const [, k, name] = m;
        out += !compiles(`\\p{${name}}`, "u") && compiles(`\\p{Script=${name}}`, "u") ? `\\${k}{Script=${name}}` : m[0];
      } else if ((m = /^\\b\{|^\\[<>]/.exec(rest))) skip("word start/end assertion");
      else if (!depth && (m = /^\\[Az]/.exec(rest))) {
        if (flags.includes("m")) skip("\\A \\z used with the multiline flag");
        out += m[0] === "\\A" ? "^" : "$";
      } else { m = [rest.slice(0, 2)]; out += m[0]; }
      i += m[0].length;
      continue;
    }
    if (depth) {
      if (/^(?:\[|&&|--|~~)/.test(rest)) skip("nested or set-operation character class");
      if (rest[0] === "]") depth = 0;
    } else if (rest[0] === "[") {
      if (/^\[\^?\[:/.test(rest)) skip("POSIX class");
      if ((m = /^\[\^?\]/.exec(rest))) skip("] at the start of a class");
      m = /^\[\^?/.exec(rest);
      depth = 1; out += m[0]; i += m[0].length;
      continue;
    } else if ((m = /^\(\?P</.exec(rest))) { out += "(?<"; i += m[0].length; continue; }
    else if ((m = /^\(\?([A-Za-z]*)(?:-([A-Za-z]+))?([:)])/.exec(rest))) {
      const [all, on, off = "", end] = m;
      if (end === ")") skip("inline flags midway");
      if (/[^imsu]/.test(on + off)) skip(`inline flags ${all}`);
      const a = on.replace("u", ""), b = off.replace("u", "");
      out += "(?" + a + (b ? "-" + b : "") + ":"; i += all.length;
      continue;
    }
    out += rest[0]; i++;
  }
  return { pattern: out, flags };
}

function unescapeBytes(s) {
  const bytes = [];
  for (let i = 0; i < s.length;) {
    let m;
    if ((m = /^\\x([0-9A-Fa-f]{2})/.exec(s.slice(i)))) bytes.push(parseInt(m[1], 16));
    else if ((m = /^\\([nrt\\0])/.exec(s.slice(i)))) bytes.push(...Buffer.from({ n: "\n", r: "\r", t: "\t", "\\": "\\", 0: "\0" }[m[1]]));
    else if (s[i] === "\\") throw Error(`unknown unescape in ${JSON.stringify(s)}`);
    else { m = [String.fromCodePoint(s.codePointAt(i))]; bytes.push(...Buffer.from(m[0])); }
    i += m[0].length;
  }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes)); }
  catch { return skip("the haystack is not valid UTF-8"); }
}

/** Does Node find the spans upstream lists? "agree", "differ" or "n/a" (a search mode JS has no equivalent of). */
function upstream(t, pattern, flags, haystack) {
  if (t.compiles === false) return compiles(pattern, flags) ? "differ" : "agree";
  if (t.bounds || t["line-terminator"] || t["match-kind"] === "all" || ["overlapping", "earliest"].includes(t["search-kind"])) return "n/a";
  const units = byte => Buffer.from(haystack).subarray(0, byte).toString().length;
  const f = t.unicode !== false && compiles(pattern, flags + "u") ? flags + "u" : flags;
  if (!compiles(pattern, f)) return "n/a";
  const found = [...haystack.matchAll(new RegExp(pattern, f + "dg" + (t.anchored ? "y" : "")))].slice(0, t["match-limit"] ?? Infinity);
  const want = t.matches.map(x => Array.isArray(x) ? x : x.span ? x.span : x.spans);
  if (found.length !== want.length) return "differ";
  return want.every((w, k) => {
    const groups = typeof w[0] === "number" ? [w] : w;
    return groups.every((g, n) => {
      const got = found[k].indices[n];
      return g.length === 0 ? got === undefined : got !== undefined && got[0] === units(g[0]) && got[1] === units(g[1]);
    });
  }) ? "agree" : "differ";
}

const literal = (p, f) => "/" + (p === "" ? "(?:)" : p.replace(/\\?([\/\n\r\u2028\u2029])|\\[\s\S]/g, (all, c) =>
  c === undefined ? all : { "/": "\\/", "\n": "\\n", "\r": "\\r", "\u2028": "\\u2028", "\u2029": "\\u2029" }[c])) + "/" + f;
const merge = (a, b) => [...new Set(a + b)].sort().join("");

const HARNESS = `
function span(x: [number, number] | undefined): string { return x === undefined ? "-" : x[0] + "," + x[1]; }
function show(m: RegExpExecArray | null): string {
  if (m === null) return "null";
  let s = JSON.stringify(m.slice()) + "@" + m.index + (m.input.length);
  const groups = m.groups;
  if (groups !== undefined) for (const k of Object.keys(groups)) s += " " + k + "=" + JSON.stringify(groups[k] ?? null);
  const indices = m.indices;
  if (indices !== undefined) {
    s += " [";
    for (let i = 0; i < indices.length; i++) s += span(indices[i]) + ";";
    s += "]";
    const named = indices.groups;
    if (named !== undefined) for (const k of Object.keys(named)) s += k + ":" + span(named[k]) + ";";
  }
  return s;
}
function execLoop(re: RegExp, s: string): string {
  let out = "";
  re.lastIndex = 0;
  for (let n = 0; n < 24; n++) {
    const m = re.exec(s);
    if (m === null) break;
    out += show(m) + ">" + re.lastIndex + " ";
    if ((m[0] ?? "") === "") re.lastIndex++;
  }
  return out + "end" + re.lastIndex;
}
let ran = 0;
function threw(id: string, e: unknown): void { console.log(id + " threw " + (e instanceof Error ? e.name : typeof e)); }
// One record that throws is one red line, not the end of every record after it.
function run(id: string, plain: RegExp, g: RegExp, s: string, name: string): void {
  ran++;
  try { probe(id, plain, g, s, name); } catch (e) { threw(id, e); }
}
// The last line: the runner holds it against the number counted from the source.
function done(): void { console.log("checks " + ran); }
function probe(id: string, plain: RegExp, g: RegExp, s: string, name: string): void {
  const sticky = new RegExp(g.source, plain.flags + "dy");
  let out = JSON.stringify([plain.source, plain.flags]) + " g:" + execLoop(g, s) + " y:";
  for (let at = 0; at <= s.length && at <= 8; at++) {
    sticky.lastIndex = at;
    out += show(sticky.exec(s)) + ">" + sticky.lastIndex + " ";
  }
  sticky.lastIndex = 0;
  out += " yloop:" + execLoop(new RegExp(g.source, g.flags + "y"), s);
  out += " x:" + show(plain.exec(s));
  out += " m:" + JSON.stringify(s.match(plain)) + JSON.stringify(s.match(g)) + " all:";
  g.lastIndex = 0;
  let n = 0;
  for (const m of s.matchAll(g)) {
    out += show(m) + " ";
    if (++n === 24) break;
  }
  const template = "<$1|$2|$10|$<" + name + ">|$<nope>|$&|$\`|$'|$$|$0>";
  g.lastIndex = 0;
  out += " r:" + JSON.stringify(s.replace(plain, template)) + JSON.stringify(s.replace(g, template)) + JSON.stringify(s.replaceAll(g, "$&$1"));
  const f = (match: string, ...rest: unknown[]): string => "{" + match + "|" + JSON.stringify(rest) + "}";
  g.lastIndex = 0;
  out += " f:" + JSON.stringify(s.replace(plain, f)) + JSON.stringify(s.replace(g, f));
  out += " sp:" + JSON.stringify(s.split(plain)) + JSON.stringify(s.split(g, 2)) + JSON.stringify(s.split(plain, 0)) + JSON.stringify(s.split(sticky, 5));
  g.lastIndex = 1;
  out += " q:" + s.search(plain) + "," + s.search(g) + "," + g.lastIndex + " t:";
  g.lastIndex = 0;
  for (let k = 0; k < 4; k++) out += g.test(s) + ":" + g.lastIndex + " ";
  out += plain.test(s);
  console.log(id + " " + out);
}
function bad(id: string, p: string, f: string): void {
  ran++;
  try {
    const re = new RegExp(p, f);
    console.log(id + " compiled " + JSON.stringify(re.source));
  } catch (e) {
    console.log(id + " " + (e instanceof Error ? e.name : "?"));
  }
}
`;

/** The flag sets of one case, merged with the pattern's own flags; `ok` is whether Node compiles it. */
export const flagSets = c => [...new Set(FLAG_SETS.map(f => merge(f, c.flags)).filter(f => !(f.includes("u") && f.includes("v"))))]
  .map(f => ({ id: `${c.id}/${f}`, f, ok: compiles(c.pattern, f) }));
const groupName = p => /\(\?<([A-Za-z_$][\w$]*)>/.exec(p)?.[1] ?? "n";

// Without u or v, TypeScript refuses \p{…} and \u{…} in a literal (TS1528, TS1530, TS1538) although Node reads them as
// plain characters. Those records run only through `new RegExp`.
export const literalOk = (p, f) => /[uv]/.test(f) || !/\\(?:[pP]|u)\{/.test(p.replace(/\\\\/g, ""));
/** The records of a case that can be written as literals. */
const written = c => flagSets(c).filter(r => !r.ok || literalOk(c.pattern, r.f));

/** Source lines for one case whose patterns are regex literals. */
export function emit(c) {
  let out = "";
  for (const { id, f, ok } of written(c)) {
    if (!ok) out += `bad(${JSON.stringify(id)}, ${JSON.stringify(c.pattern)}, ${JSON.stringify(f)});\n`;
    else out += `run(${JSON.stringify(id)}, ${literal(c.pattern, f)}, ${literal(c.pattern, merge(f, "dg"))}, ${JSON.stringify(c.haystack)}, ${JSON.stringify(groupName(c.pattern))});\n`;
  }
  return out;
}

// The same checks with `new RegExp`: one program, one JSON array of strings per input line.
const READ = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const lines: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
`;
const FROM_INPUT = READ + HARNESS + `for (const line of lines) {
  const [id = "", p = "", f = "", all = "", s = "", name = "", ok = ""] = JSON.parse(line) as string[];
  if (ok === "") bad(id, p, f);
  else {
    try { run(id, new RegExp(p, f), new RegExp(p, all), s, name); } catch (e) { ran++; threw(id, e); }
  }
}
done();
`;
const rows = c => flagSets(c).map(({ id, f, ok }) => JSON.stringify([id, c.pattern, f, merge(f, "dg"), c.haystack, groupName(c.pattern), ok ? "1" : ""]));
// One check is one case under one flag set.
const records = list => list.reduce((n, c) => n + flagSets(c).length, 0);
const inputsOf = (prefix, list) => Array.from({ length: Math.ceil(list.length / PER_INPUT) }, (_, i) =>
  { const part = list.slice(i * PER_INPUT, (i + 1) * PER_INPUT);
    return { id: `${prefix}-${i}`, checks: records(part), text: part.flatMap(rows).join("\n") }; });

// Exponential backtracking, kept apart and bounded: at most 2^18 paths each.
const BACKTRACK = [
  ["(a+)+b", "a".repeat(18)], ["(a|a)*b", "a".repeat(18)], ["(a*)*\\1b", "a".repeat(14)], ["(?:a?){18}a{18}", "a".repeat(18)],
  ["(x+x+)+y", "x".repeat(18)], ["((a)|b|a)*?c", "ab".repeat(9)], ["(?<=(a|a)+)b", "a".repeat(16) + "b"], ["(.*)*\\d", "abcdefghij1"],
];
// What the focus list asks for and the random generator of tools/regex-dfz does not pair with replace templates,
// split limits or literals: empty advance, surrogates, case folding, lookbehind, unmatched groups, properties.
const FOCUS = [
  ["", "a\u{1f600}b"], ["(?:)", "\ud83d\ude00\ud83d"], ["x*", "\u{1f600}\u{1f600}x"], ["\\b", "ab cd_\u017f"], ["$|^", "a\nb\r\n"],
  [".", "\u{1f600}\ud800\udc00\udc00\ud800"], ["\\ud83d", "\u{1f600}\ud83d"], ["\\ude00", "\u{1f600}\ude00"], ["[\\ud83d\\ude00]", "\u{1f600}\ude00"],
  ["(\\ud83d)\\1", "\ud83d\ud83d\ude00"], ["[\\u{1f600}-\\u{1f64f}]+", "a\u{1f600}\u{1f610}b"],
  ["s|k|ß|σ|i", "ſKẞΣςİısSkK"], ["[a-z]+", "ſKabIİ"], ["[^a-z]", "ſKA"], ["\\w+", "aſKb_1"], ["\\W", "ſKk"],
  ["(ß)\\1", "ßẞ"], ["(σ)\\1+", "σΣς"], ["\\u{10400}", "\u{10428}\u{10400}"], ["ǅ|ᾳ", "ǄǅǆᾼΙͅ"],
  ["(?<=(\\d)(\\d*))x", "123x"], ["(?<=(\\d+)(\\d))x", "123x"], ["(?<!a(b)?)c", "abcxc"], ["(?<=\\1(a))b", "aab"],
  ["(?<=(?<k>.)\\k<k>)c", "aac\u{1f600}\u{1f600}c"], ["(?<=^|,)([^,]*)", "a,,bc,"], ["(?=(a+?))\\1b", "aaab"],
  ["(a)?(b)?c", "c ac bc"], ["(?:(a)|b)*", "abab"], ["(z)((a+)?(b+)?(c))*", "zaacbbbcac"], ["(a)|\\1x", "xax"],
  ["(?<y>\\d{4})-(?<m>\\d\\d)|(?<y2>\\d\\d)/(?<m2>\\d)", "2024-01 99/1"], ["(?<d>a)|(?<d>b)", "ba"],
  ["\\p{L}+", "abπ中\u{10400}1"], ["\\P{L}+", "a1 \u{1f600}b"], ["\\p{Script=Greek}\\p{Lu}?", "αΒγ"], ["\\p{Script_Extensions=Hira}", "ー・ぁ"],
  ["\\p{Emoji_Presentation}", "a\u{1f600}©"], ["[^\\p{Ll}]", "aAſ"], ["\\p{Lu}", "aAǅ"], ["[\\p{ASCII}--\\p{L}]+", "a1!b"],
  ["[\\q{abc|d}]", "abcd"], ["\\p{RGI_Emoji}", "👨‍👩‍👧🇯🇵1️⃣"], ["a.c", "a\nc a\u2028c"], ["^a$", "b\na\u2029a"],
];

const REPORT = `
let ran = 0;
// Length and checksum of every item: a long list cannot hide a wrong one.
function sum(list: (string | undefined)[]): string {
  let n = 0, h = 0;
  for (const item of list) {
    const s = item ?? "\u0000";
    n += s.length;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    h = (h * 31 + 1) | 0;
  }
  return n + "#" + (h >>> 0);
}
function report(id: string, re: RegExp, words: string[]): void {
  for (let i = 0; i < words.length; i += 100) {
    let out = "";
    for (const w of words.slice(i, i + 100)) {
      re.lastIndex = 0;
      const m = re.exec("a" + w + "b");
      ran++;
      out += m === null ? "null;" : m.index + ":" + JSON.stringify(m[0] ?? "") + ";";
    }
    console.log(id + "/" + i + " " + out);
  }
  const all = words.join(" x ");
  re.lastIndex = 0;
  const found = all.match(re) ?? [];
  const rest = all.replace(re, ""), parts = all.split(re);
  console.log(id + "/all " + found.length + " " + sum(found) + " " + rest.length + " " + sum([rest]) + " " + parts.length + " " + sum(parts));
  console.log("checks " + (ran + 1));
}
`;

let counted;
export const accounting = () => counted;

/** One record (or one emoji string) gets another subject: the program still runs every check, one value differs. */
export function sabotage(program, input) {
  if (input && program.id === "ctor") {
    const rows = input.text.split("\n").map(line => JSON.parse(line));
    const row = rows.find(r => r[6] !== "");
    if (!row) throw Error("nothing to break in " + input.id);
    row[4] += "!";
    return { text: rows.map(r => JSON.stringify(r)).join("\n") };
  }
  if (input) {
    const lines = input.text.split("\n");
    lines[2] += "!";
    return { text: lines.join("\n") };
  }
  return { files: { "main.ts": breakSource(program.files["main.ts"]) } };
}
function breakSource(source) {
  const emoji = 'const words: string[] = "';
  if (source.includes(emoji)) return source.replace(emoji, () => emoji + "!");
  const broken = source.replace(/^(run\(.*, )("(?:[^"\\]|\\.)*")(, "(?:[^"\\]|\\.)*"\);)/m, (_, a, s, b) => a + JSON.stringify(JSON.parse(s) + "!") + b);
  if (broken === source) throw Error("nothing to break");
  return broken;
}

export function convert(dir) {
  const count = {}, add = k => { count[k] = (count[k] ?? 0) + 1; };
  const skipped = {};
  let total = 0;
  const cases = [];
  const data = join(dir, "testdata");
  for (const file of [...readdirSync(data), ...readdirSync(join(data, "fowler")).map(f => "fowler/" + f)].filter(f => f.endsWith(".toml")).sort()) {
    const text = readFileSync(join(data, file), "utf8");
    // Counted from the file itself, not from what the parser returns.
    total += text.match(/^\[\[test\]\]/gm)?.length ?? 0;
    for (const t of parseToml(text, file)) {
      const id = `${file.slice(0, -5)}/${t.name}`;
      try {
        const patterns = [t.regex].flat();
        if (patterns.length !== 1) skip("multiple or zero patterns");
        const haystack = t.unescape ? unescapeBytes(t.haystack) : t.haystack;
        const js = translate(patterns[0]);
        if (t["case-insensitive"]) js.flags = merge(js.flags, "i");
        const c = { id, pattern: js.pattern, flags: merge(js.flags, ""), haystack };
        add("upstream reference " + upstream(t, c.pattern, c.flags, haystack));
        if (haystack.length > 4000) skip("haystack longer than 4000");
        cases.push(c);
      } catch (e) {
        if (!(e instanceof Skip)) throw Error(`${id}: ${e.message}`);
        skipped[e.message] = (skipped[e.message] ?? 0) + 1;
      }
    }
  }
  // The same pattern, flags and haystack appear in several files.
  const unique = [...new Map(cases.map(c => [JSON.stringify([c.pattern, c.flags, c.haystack]), c])).values()];
  if (cases.length > unique.length) skipped["duplicate pattern, flags and input"] = cases.length - unique.length;
  counted = { source: total, converted: unique.length, skipped };
  // expensive.toml is slow by construction of the input, not by backtracking in JS; it runs with the rest.
  const focus = FOCUS.map(([pattern, haystack], i) => ({ id: `focus/${i}`, pattern, flags: "", haystack }));
  const back = BACKTRACK.map(([pattern, haystack], i) => ({ id: `backtrack/${i}`, pattern, flags: "", haystack }));
  console.log(JSON.stringify({ cases: unique.length, focus: focus.length, backtrack: back.length, ...count }));

  // Every case goes through `new RegExp`; every second one is also written as literals, the other path in the compiler.
  const half = unique.filter((_, i) => i % 2 === 0);
  const literals = (id, list) => ({ id, checks: list.reduce((n, c) => n + written(c).length, 0), files: { "main.ts": HARNESS + list.map(emit).join("") + "done();\n" } });
  const every = [...focus, ...back, ...unique].flatMap(c => flagSets(c).map(r => ({ ...r, p: c.pattern })));
  console.log(JSON.stringify({ records: every.length, "Node cannot compile; only the error name is compared": every.filter(r => !r.ok).length,
    "cannot be written as a literal; only new RegExp": every.filter(r => r.ok && !literalOk(r.p, r.f)).length }));
  const programs = [
    { id: "ctor", files: { "main.ts": FROM_INPUT }, inputs: [...inputsOf("focus", focus), ...inputsOf("backtrack", back), ...inputsOf("rust", unique)] },
    literals("literal-focus", focus),
    literals("literal-backtrack", back),
  ];
  for (let i = 0; i * PER_PROGRAM < half.length; i++) programs.push(literals(`literal-rust-${i}`, half.slice(i * PER_PROGRAM, (i + 1) * PER_PROGRAM)));

  const words = readFileSync(join(dir, "emoji-index-strings.txt"), "utf8").split("\n").filter(Boolean);
  const emoji = [["javascript", "g"], ["javascript-u", "gu"], ["javascript-v", "gv"]]
    .map(([variant, flags]) => ({ variant, flags, source: readFileSync(join(dir, `emoji-${variant}.txt`), "utf8").trim() }));
  if (!words.length) throw Error("no emoji words");
  // Every string of the index is a check, and the whole-text operations are one more.
  const checks = words.length + 1;
  programs.push({ id: "emoji-ctor",
    files: { "main.ts": READ + REPORT + `const [flags = "", source = "", ...words] = lines;\nreport("e", new RegExp(source, flags), words);\n` },
    inputs: emoji.map(e => ({ id: e.variant, checks, text: [e.flags, e.source, ...words].join("\n") })) });
  for (const { variant, flags, source } of emoji) programs.push({ id: `emoji-literal-${variant}`, checks,
    files: { "main.ts": REPORT + `const words: string[] = ${JSON.stringify(words.join("\n"))}.split("\\n");\nreport("e", ${literal(source, flags)}, words);\n` } });
  return programs;
}

export function selfTest() {
  const [t] = parseToml(`# c\n[[test]]\nname = "a\\tb"\nregex = '''x'y'''\nmatches = [\n  [0, 1], # c\n  [],\n]\nunicode = false\nx = { id = 0, span = [1, 2] }\n`);
  if (JSON.stringify(t) !== JSON.stringify({ name: "a\tb", regex: "x'y", matches: [[0, 1], []], unicode: false, x: { id: 0, span: [1, 2] } })) throw Error("toml: " + JSON.stringify(t));
  for (const bad of ["a = 1\n", "[[test]]\na = 1.5\n", "[[test]]\n[t]\n", '[[test]]\na = "\\q"\n']) {
    let refused = false;
    try { parseToml(bad); } catch { refused = true; }
    if (!refused) throw Error("toml accepted " + JSON.stringify(bad));
  }
  const got = translate("(?i)(?P<a>x)\\x{41}\\pL\\z");
  if (got.pattern !== "(?<a>x)\\u{41}\\p{L}$" || got.flags !== "i") throw Error("translate: " + JSON.stringify(got));
  for (const bad of ["a(?i)b", "[[:alpha:]]", "[a&&b]", "(?x)a"]) {
    let refused = false;
    try { translate(bad); } catch (e) { refused = e instanceof Skip; }
    if (!refused) throw Error("translate accepted " + bad);
  }
  if (breakSource('run("a", /x/, /x/dg, "y", "n");\n') !== 'run("a", /x/, /x/dg, "y!", "n");\n') throw Error("breakSource");
  if (literalOk("\\p{L}", "i") || literalOk("a\\u{41}", "") || !literalOk("\\\\p{L}", "") || !literalOk("\\p{L}", "iu")) throw Error("literalOk");
  if (literal("a/b\\/\n", "g") !== "/a\\/b\\/\\n/g" || literal("", "") !== "/(?:)/") throw Error("literal: " + literal("a/b\\/\n", "g"));
}
