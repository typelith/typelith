// JSONTestSuite: test_parsing/ (y_ must be accepted, n_ rejected, i_ is Node's choice) and test_transform/.
// The programs read the bytes as base64 from their input. Valid UTF-8 is decoded strictly (keeping a BOM) and parsed; other
// bytes are decoded leniently and parsed. Node runs both. `lith:serde` takes the bytes themselves, and Node has
// no such module: its expectation is computed here, a strict UTF-8 decode (failure is a SerdeError, the BOM is
// dropped by the decoder) followed by JSON.parse.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PER_INPUT = 40;
const DEEP = 1000;
const strict = bytes => { try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return undefined; } };
const parsed = text => { try { return { ok: show(JSON.parse(text)) }; } catch (e) { return { error: e.name }; } };

/** Deepest bracket nesting, strings not counted. */
function depth(bytes) {
  let now = 0, most = 0, quoted = false;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (quoted) { if (c === 92) i++; else if (c === 34) quoted = false; }
    else if (c === 34) quoted = true;
    else if (c === 91 || c === 123) most = Math.max(most, ++now);
    else if (c === 93 || c === 125) now--;
  }
  return most;
}

/** The filename's verdict against Node's, for text that is valid UTF-8. */
function check(c) {
  const text = strict(c.bytes);
  if (text === undefined || !c.name.startsWith("test_parsing/")) return;
  const verdict = c.name.slice("test_parsing/".length, "test_parsing/".length + 2);
  const accepted = "ok" in parsed(text);
  if (verdict === "y_" && !accepted || verdict === "n_" && accepted) throw Error(`${c.name}: Node ${accepted ? "accepts" : "rejects"} it`);
}

function serdeExpected(bytes) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return "SerdeError"; }
  const r = parsed(text);
  return "ok" in r ? "ok " + r.ok : "SerdeError";
}

// One line of an input file: "<strict|lossy> <index> <file name> <bytes as base64>", tab separated.
const head = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const rows: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
let checks = 0;
function name(e: unknown): string { return e instanceof Error ? e.name : typeof e; }
// JSON.stringify writes -0 as 0 and an overflowed number as null: the value is printed as it is.
function show(v: unknown): string {
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (Array.isArray(v)) {
    const out: string[] = [];
    for (let i = 0; i < v.length; i++) out.push(show(v[i]));
    return "[" + out.join(",") + "]";
  }
  if (typeof v !== "object" || v === null) return String(JSON.stringify(v));
  const map = v as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(map)) out.push(JSON.stringify(k) + ":" + show(map[k]));
  return "{" + out.join(",") + "}";
}
`;
const loop = body => `for (const row of rows) {
  const fields = row.split("\\t");
  const label = (fields[1] ?? "") + " " + (fields[2] ?? "");
  // Outside the try: a decoder that throws SyntaxError would pass every n_ file.
  const bytes = Uint8Array.fromBase64(fields[3] ?? "");
  checks++;
  try {
${body}
  } catch (e) { console.log(label + " " + name(e)); }
}
console.log("checks " + checks);
`;
const parse = head + loop(`    const decoder = fields[0] === "strict" ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }) : new TextDecoder("utf-8");
    const value: unknown = JSON.parse(decoder.decode(bytes));
    console.log(label + " ok " + show(value));`);
const serde = `import { decode, json } from "lith:serde";\n` + head + loop(
  `    const value = decode<unknown>(json, bytes);
    console.log(label + " ok " + show(value));`);

/** `show` of the program, for the expectation computed here. */
const show = v => typeof v === "number" ? Object.is(v, -0) ? "-0" : String(v)
  : Array.isArray(v) ? "[" + v.map(show).join(",") + "]"
  : typeof v !== "object" || v === null ? JSON.stringify(v)
  : "{" + Object.keys(v).map(k => JSON.stringify(k) + ":" + show(v[k])).join(",") + "}";

const rows = cases => cases.map((c, i) =>
  [strict(c.bytes) === undefined ? "lossy" : "strict", i, c.name, Buffer.from(c.bytes).toString("base64")].join("\t")).join("\n");

/** Shallow files share inputs; a deeply nested one has its own, so a trap ends only its own run. */
function programs(cases) {
  cases.forEach(check);
  const groups = [];
  const shallow = cases.filter(c => depth(c.bytes) <= DEEP);
  for (let i = 0; i < shallow.length; i += PER_INPUT) groups.push([String(i / PER_INPUT), shallow.slice(i, i + PER_INPUT)]);
  for (const c of cases) if (depth(c.bytes) > DEEP) groups.push(["deep-" + c.name.slice(c.name.indexOf("/") + 1, -".json".length), [c]]);
  return [
    { id: "parse", files: { "main.ts": parse }, inputs: groups.map(([id, l]) => ({ id, checks: l.length, text: rows(l) })) },
    { id: "serde", files: { "main.ts": serde }, inputs: groups.map(([id, l]) => ({ id, checks: l.length, text: rows(l),
      expected: l.map((c, i) => `${i} ${c.name} ${serdeExpected(c.bytes)}\n`).join("") + `checks ${l.length}\n` })) },
  ];
}

export function convert(dir) {
  const cases = ["test_parsing", "test_transform"].flatMap(sub => readdirSync(join(dir, "suite", sub))
    .filter(f => f.endsWith(".json")).sort().map(f => ({ name: sub + "/" + f, bytes: readFileSync(join(dir, "suite", sub, f)) })));
  if (cases.length !== 340) throw Error(`${cases.length} files, not 340`);
  return programs(cases);
}

// Every file is run: convert() refuses a directory that does not have all of them.
export const accounting = () => ({ source: 340, converted: 340, skipped: {} });

/** The first file of the input becomes another valid document. */
export function sabotage(program, one) {
  const [first, ...rest] = one.text.split("\n");
  const fields = first.split("\t");
  return { text: [[...fields.slice(0, 3), Buffer.from("[12345]").toString("base64")].join("\t"), ...rest].join("\n") };
}

export function selfTest() {
  const file = (name, ...bytes) => ({ name: "test_parsing/" + name, bytes: Buffer.from(bytes.join(""), "latin1") });
  const [plain, typed] = programs([file("y_a.json", "[1]"), file("i_b.json", '["\xff"]'), file("n_c.json", "[".repeat(DEEP + 1))]);
  if (plain.inputs.map(i => i.id).join(" ") !== "0 deep-n_c") throw Error("json converter: inputs");
  if (!plain.inputs[0].text.startsWith("strict\t0\ttest_parsing/y_a.json\tWzFd\nlossy\t1\t")) throw Error("json converter: rows");
  if (typed.inputs[0].expected !== "0 test_parsing/y_a.json ok [1]\n1 test_parsing/i_b.json SerdeError\nchecks 2\n") throw Error("json converter: serde");
  if (show([-0, 1e400, { a: null }]) !== '[-0,Infinity,{"a":null}]') throw Error("json converter: show");
  if (depth(Buffer.from('["[[", {}]')) !== 2) throw Error("json converter: depth");
  for (const bad of [file("y_bad.json", "["), file("n_bad.json", "1")]) {
    let refused = false;
    try { programs([bad]); } catch { refused = true; }
    if (!refused) throw Error(`${bad.name} was not reported`);
  }
}
