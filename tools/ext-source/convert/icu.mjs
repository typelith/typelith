// ICU 79 collation vectors against Intl.Collator. Numbers and dates of ICU are not converted (what is left of
// them after version and registered differences is small and already compared with Node elsewhere).
// "-order" inputs expect what the vector file says. "-node" inputs print the sign itself (and the resolved locale) and
// Node is the reference: a comparator that answered 0 for everything would satisfy the root order file.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PER_INPUT = 20000;
// Data rows of the pinned files: lines of the root order, relation lines of collationtest.txt.
const ROWS = { order: 210186 };
const LOCALES = ["en", "de", "zh", "lt", "lv", "et", "sq", "th", "da", "hi", "ro", "fr", "el"];

const lines = (dir, file) => readFileSync(join(dir, file), "utf8").split("\n");
const units = s => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16)).join(".");

function orderRow(line) {
  if (!/^[0-9A-F]{4,6}( [0-9A-F]{4,6})*\s*$/.test(line)) throw Error(`not a collation vector: ${line.slice(0, 80)}`);
  return units(String.fromCodePoint(...line.trim().split(" ").map(h => parseInt(h, 16))));
}

function unescape(s) {
  return s.replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)/g, (_, e) => {
    if (e.length > 1) return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (e === "\\") return e;
    throw Error(`unknown escape: \\${e}`);
  });
}

/** Settings of collationtest that Intl.Collator has an option for; the reason when there is none. */
function options(settings) {
  const o = {};
  for (const [k, v] of settings) {
    if (k === "strength" && ["primary", "secondary", "tertiary"].includes(v)) o.strength = v;
    else if (k === "caseLevel") o.caseLevel = v === "on";
    else if (k === "caseFirst" && ["upper", "lower", "off"].includes(v)) o.caseFirst = v === "off" ? "false" : v;
    else if (k === "numeric") o.numeric = v === "on" ? "true" : "false";
    else if (k === "alternate" && v === "non-ignorable") continue;
    else return { reason: `setting Intl has no option for: ${k}` };
  }
  const { strength = "tertiary", caseLevel = false, caseFirst = "", numeric = "" } = o;
  if (caseLevel && strength !== "primary") return { reason: "setting Intl has no option for: caseLevel above primary" };
  const sensitivity = caseLevel ? "case" : { primary: "base", secondary: "accent", tertiary: "variant" }[strength];
  return { fields: [sensitivity, caseFirst, numeric] };
}

/** `rows` are the comparisons Intl can express; `skipped` counts the other relation lines by reason. */
export function parseTailored(text) {
  const rows = [], skipped = {};
  let source = 0, locale = "", rules = false, settings = new Map(), previous = "", comparing = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("**")) { comparing = false; continue; }
    if (line.startsWith("@ ")) {
      const [, kind, value] = /^@ (\S+)\s*(\S*)/.exec(line);
      rules = kind === "rules";
      locale = kind === "root" ? "en" : value;
      if (!["root", "rules", "locale"].includes(kind)) throw Error(`unknown directive: ${line}`);
      settings = new Map();
      comparing = false;
      continue;
    }
    if (line.startsWith("% ")) {
      const [, k, v] = /^% ([A-Za-z]+)[= ](.*?)(\s+#.*)?$/.exec(line);
      settings.set(k, v.trim());
      continue;
    }
    if (line.startsWith("* ")) {
      comparing = line.startsWith("* compare");
      previous = "";
      continue;
    }
    const relation = /^(<[0-9ic]?|=)(\s+(.*?))?(\s+#.*)?$/.exec(line);
    if (!comparing || !relation) continue;
    source++;
    const current = unescape((relation[3] ?? "").trim()), before = previous;
    previous = current;
    const o = options(settings);
    let reason = rules ? "custom rules (Intl has none)" : o.reason;
    if (!reason && !/^[a-z]{2,3}(-[A-Z]{2})?(-u-co-[a-z]+)?$/.test(locale)) reason = "locale written with keywords Intl does not read";
    if (reason) { skipped[reason] = (skipped[reason] ?? 0) + 1; continue; }
    rows.push({ locale, fields: o.fields, a: before, b: current, sign: relation[1] === "=" ? 0 : -1 });
  }
  return { rows, skipped, source };
}

const HEAD = `import { readFileSync } from "lith:fs";
import { env } from "lith:process";
const rows: string[] = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").split("\\n");
function dec(t: string): string {
  let s = "";
  for (const u of t.split(".")) if (u !== "") s += String.fromCharCode(parseInt(u, 16));
  return s;
}
const node = (rows[0] ?? "") === "node";
let ran = 0;
`;
const failed = `  } catch (e) {
    console.log(i + " THREW " + (e instanceof Error ? e.name : typeof e));
  }
}
console.log("checks " + ran);
`;

const ORDER = HEAD + `const c = new Intl.Collator("en");
console.log("locale " + c.resolvedOptions().locale);
let previous = dec(rows[1] ?? "");
for (let i = 2; i < rows.length; i++) {
  ran++;
  try {
    const s = dec(rows[i] ?? "");
    const sign = Math.sign(c.compare(previous, s));
    const back = Math.sign(c.compare(s, previous));
    previous = s;
    const odd = back !== 0 - sign ? " asymmetric " + back : "";
    console.log(i + " " + (node ? String(sign) : sign <= 0 ? "ordered" : "1") + odd);
` + failed;

const TAILORED = HEAD + `function collator(locale: string, sensitivity: string, caseFirst: string, numeric: string): Intl.Collator {
  const o: Intl.CollatorOptions = {};
  if (sensitivity === "base") o.sensitivity = "base";
  else if (sensitivity === "accent") o.sensitivity = "accent";
  else if (sensitivity === "case") o.sensitivity = "case";
  else o.sensitivity = "variant";
  if (caseFirst === "upper") o.caseFirst = "upper";
  else if (caseFirst === "lower") o.caseFirst = "lower";
  else if (caseFirst === "false") o.caseFirst = "false";
  if (numeric !== "") o.numeric = numeric === "true";
  return new Intl.Collator(locale, o);
}
for (let i = 1; i < rows.length; i++) {
  ran++;
  try {
    const f = (rows[i] ?? "").split(";");
    const c = collator(f[0] ?? "", f[1] ?? "", f[2] ?? "", f[3] ?? "");
    const sign = Math.sign(c.compare(dec(f[4] ?? ""), dec(f[5] ?? "")));
    console.log(i + " " + sign + (node ? " " + c.resolvedOptions().locale : ""));
` + failed;

let tally;
export const accounting = () => tally;
const files = main => ({ "main.ts": main, "package.json": JSON.stringify({ lith: { locales: LOCALES } }) });

export function convert(dir) {
  const order = lines(dir, "CollationTest_NON_IGNORABLE_SHORT.txt").filter(l => l && !l.startsWith("#")).map(orderRow);
  if (order.length !== ROWS.order) throw Error(`order: ${order.length} rows, the pinned file has ${ROWS.order}`);
  const orderInputs = [];
  // Every adjacent pair of the file once: a chunk starts with the last row of the one before.
  for (let at = 0, n = 0; at + 1 < order.length; at += PER_INPUT, n++) {
    const part = order.slice(at, at + PER_INPUT + 1), checks = part.length - 1;
    orderInputs.push({ id: `order${n}`, checks, text: ["order", ...part].join("\n"),
      expected: "locale en\n" + Array.from({ length: checks }, (_, i) => `${i + 2} ordered\n`).join("") + `checks ${checks}\n` });
    orderInputs.push({ id: `node${n}`, checks, text: ["node", ...part].join("\n") });
  }
  const { rows, skipped, source } = parseTailored(readFileSync(join(dir, "collationtest.txt"), "utf8"));
  const text = mode => [mode, ...rows.map(r => [r.locale, ...r.fields, units(r.a), units(r.b)].join(";"))].join("\n");
  const pairs = order.length - 1;
  tally = { source: pairs + source, converted: pairs + rows.length, skipped };
  return [
    { id: "order", files: files(ORDER), inputs: orderInputs },
    { id: "tailored", files: files(TAILORED), inputs: [
      { id: "vec", checks: rows.length, text: text("order"), expected: rows.map((r, i) => `${i + 1} ${r.sign}\n`).join("") + `checks ${rows.length}\n` },
      { id: "node", checks: rows.length, text: text("node") },
    ] },
  ];
}

/** The second row's answer is replaced by 1 (order) or 7 (tailored): the program runs on and counts the same. */
export function sabotage(program) {
  const [from, to] = program.id === "order" ? ["const sign = Math.sign(c.compare(previous, s));", "const sign = i === 3 ? 1 : Math.sign(c.compare(previous, s));"]
    : ["console.log(i + \" \" + sign +", "console.log(i + \" \" + (i === 2 ? 7 : sign) +"];
  const main = program.files["main.ts"], broken = main.replace(from, to);
  if (broken === main) throw Error(`${program.id}: nothing to sabotage`);
  return { files: { "main.ts": broken } };
}

export function selfTest() {
  if (orderRow("0061 1F600") !== "61.d83d.de00") throw Error("icu converter: code points");
  const got = parseTailored("** test: t\n@ root\n% strength=primary\n* compare\n<1 a\n= \\u0041\n@ rules\n&a<b\n* compare\n<1 b # c\n");
  if (got.source !== 3 || got.rows.length !== 2 || got.rows[1].b !== "A" || got.rows[1].sign !== 0 || got.rows[0].fields[0] !== "base") throw Error("icu converter: tailored");
  let refused = false;
  try { orderRow("0061 xyz"); } catch { refused = true; }
  if (!refused) throw Error("a damaged vector was accepted");
}
