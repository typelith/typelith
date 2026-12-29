// toml-test: every file of the TOML 1.0.0 list goes through lith:serde. A valid document must decode to the value
// its tagged JSON names, an invalid one must throw SerdeError. A program prints "<file> ok" for each.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PER_INPUT = 40;
const DATES = new Set(["datetime", "datetime-local", "date-local", "time-local"]);

/** One spelling per instant: the wire keeps the source lexeme, and the official JSON writes another. */
function instant(s) {
  return s.toUpperCase().replace(/^(\d{4}-\d\d-\d\d) /, "$1T").replace("+00:00", "Z").replace("-00:00", "Z")
    .replace(/(\.\d*?)0+(?=$|[Z+-])/, "$1").replace(/\.(?=$|[Z+])/, "").replace(/(:\d\d)\.(?=-)/, "$1");
}
const number = x => Object.is(x, -0) ? "-0" : String(x);
function scalar(type, value) {
  if (type === "string") return JSON.stringify(value);
  if (type === "bool") return value;
  if (type === "integer") {
    const v = BigInt(value);
    return Number.isSafeInteger(Number(v)) ? String(Number(v)) : v + "n";
  }
  if (type === "float") {
    if (/nan$/.test(value)) return "NaN";
    if (/inf$/.test(value)) return value.startsWith("-") ? "-Infinity" : "Infinity";
    if (Number.isNaN(Number(value))) throw Error("not a float: " + value);
    return number(Number(value));
  }
  if (DATES.has(type)) return JSON.stringify(instant(value));
  throw Error("unknown type " + type);
}
/** Canonical text of a tagged value; `dates` collects the paths whose strings are instants. */
export function canonical(v, path, dates) {
  if (Array.isArray(v)) return "[" + v.map((x, i) => canonical(x, path + "/" + i, dates)).join(",") + "]";
  const keys = Object.keys(v).sort();
  if (keys.length === 2 && keys[0] === "type" && keys[1] === "value" && typeof v.value === "string") {
    if (DATES.has(v.type)) dates.push(path);
    return scalar(v.type, v.value);
  }
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(v[k], path + "/" + JSON.stringify(k), dates)).join(",") + "}";
}

/** One program for a whole format: the vectors come from the input file, so it is built once per mode. */
export const source = format => `import { ${format}, json, decode, SerdeError } from "lith:serde";
import { readFileSync } from "lith:fs";
import { env } from "lith:process";

interface Row {
  id: string;
  text: string;
  /** Set when the document is not UTF-8. */
  bytes: number[] | null;
  /** null: there is no value to accept. */
  want: string | null;
  /** Paths whose strings are instants. */
  dates: string[];
  /** A refusal passes. */
  refusable: boolean;
}
let dates: string[] = [];
let checks = 0;
function instant(s: string): string {
  return s.toUpperCase().replace(/^(\\d{4}-\\d\\d-\\d\\d) /, "$1T").replace("+00:00", "Z").replace("-00:00", "Z")
    .replace(/(\\.\\d*?)0+(?=$|[Z+-])/, "$1").replace(/\\.(?=$|[Z+])/, "").replace(/(:\\d\\d)\\.(?=-)/, "$1");
}
function canon(v: unknown, path: string): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (typeof v === "bigint") return String(v) + "n";
  if (typeof v === "string") return JSON.stringify(dates.includes(path) ? instant(v) : v);
  if (Array.isArray(v)) {
    const out: string[] = [];
    for (let i = 0; i < v.length; i++) out.push(canon(v[i], path + "/" + i));
    return "[" + out.join(",") + "]";
  }
  const map = v as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(map).sort()) out.push(JSON.stringify(k) + ":" + canon(map[k], path + "/" + JSON.stringify(k)));
  return "{" + out.join(",") + "}";
}
function check(row: Row): void {
  dates = row.dates;
  const bytes = row.bytes;
  let got: string;
  try {
    got = canon(decode<unknown>(${format}, bytes === null ? row.text : new Uint8Array(bytes)), "");
  } catch (e) {
    if (!(e instanceof SerdeError)) console.log(row.id + " threw " + String(e));
    else if (/Error:/.test(e.expected)) console.log(row.id + " internal " + e.expected);
    else console.log(row.id + (row.refusable ? " ok" : " refused " + e.message));
    return;
  }
  if (row.want === null) console.log(row.id + " ACCEPTED " + got);
  else console.log(row.id + (got === row.want ? " ok" : " WRONG " + got + " want " + row.want));
}

for (const row of decode<Row[]>(json, readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8"))) {
  checks++;
  check(row);
}
console.log("checks " + checks);
`;

/** The document of a row: a string, or the bytes when they are not UTF-8. */
export function document(bytes) {
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), bytes: null }; }
  catch { return { text: "", bytes: [...bytes] }; }
}
function row(id, bytes, json) {
  const dates = [];
  const want = json === undefined ? null : canonical(JSON.parse(json), "", dates);
  return { id, ...document(bytes), want, dates, refusable: want === null };
}
export function inputs(name, rows) {
  const out = [];
  for (let i = 0; i < rows.length; i += PER_INPUT) {
    const part = rows.slice(i, i + PER_INPUT);
    out.push({ id: `${name}/${i / PER_INPUT}`, checks: part.length, text: JSON.stringify(part),
      expected: part.map(r => r.id + " ok\n").join("") + `checks ${part.length}\n` });
  }
  return out;
}

let account = { source: 0, converted: 0, skipped: {} };
export const accounting = () => account;

/** The first row of the input becomes a document that does not decode to what the row wants. */
export const broken = (text, document) => {
  const [first, ...rest] = JSON.parse(text);
  return { text: JSON.stringify([{ ...first, text: document, bytes: null, want: '{"a":2}', dates: [], refusable: false }, ...rest]) };
};
export const sabotage = (program, one) => broken(one.text, "a=1");

export function convert(dir, { limit }) {
  const tests = join(dir, "suite/tests");
  const list = readFileSync(join(tests, "files-toml-1.0.0"), "utf8").trim().split("\n").filter(f => f.endsWith(".toml"));
  const rows = list.map(f => {
    const valid = f.startsWith("valid/");
    if (!valid && !f.startsWith("invalid/")) throw Error("unexpected file " + f);
    return row(f.slice(0, -5), readFileSync(join(tests, f)), valid ? readFileSync(join(tests, f.slice(0, -5) + ".json"), "utf8") : undefined);
  });
  const bad = rows.filter(r => r.want === null), good = rows.filter(r => r.want !== null);
  console.error(`toml 1.0.0: ${good.length} valid, ${bad.length} invalid`);
  // `limit` counts documents; a limited run takes both kinds.
  const take = list => list.slice(0, limit === Infinity ? list.length : Math.ceil(limit / 2));
  const all = [...inputs("valid", take(good)), ...inputs("invalid", take(bad))];
  const converted = all.reduce((n, i) => n + i.checks, 0);
  account = { source: list.length, converted, skipped: list.length > converted ? { "--limit": list.length - converted } : {} };
  return [{ id: "toml", files: { "main.ts": source("toml") }, inputs: all }];
}

export function selfTest() {
  const good = row("g", Buffer.from("a=1"), '{"b":{"type":"float","value":"-0"},"a":[{"type":"datetime","value":"1987-07-05T17:45:00.500Z"}],"c":{"type":"integer","value":"9223372036854775807"}}');
  if (good.want !== '{"a":["1987-07-05T17:45:00.5Z"],"b":-0,"c":9223372036854775807n}' || good.dates[0] !== '/"a"/0') throw Error("toml converter: " + good.want);
  if (instant("1987-07-05 17:45:00.000+00:00") !== "1987-07-05T17:45:00Z" || instant("07:32:00.100-07:00") !== "07:32:00.1-07:00") throw Error("toml instants");
  if (document(Buffer.from([0x61, 0xff])).bytes?.length !== 2) throw Error("bytes that are not UTF-8");
  let refused = false;
  try { row("b", Buffer.from(""), '{"a":{"type":"nope","value":"1"}}'); } catch { refused = true; }
  if (!refused) throw Error("an unknown tag was accepted");
}
