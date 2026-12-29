// yaml-test-suite src/: a case that the suite marks `fail` must throw SerdeError, one with `json` must decode to it.
// lith:serde reads one document, string keys, no tags, anchors or aliases (serde-config.ts), so
//   tags / anchors: a refusal or the official value passes;
//   several documents, or no JSON form: only a refusal passes.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { broken, document, inputs, source } from "./toml.mjs";

let account = { source: 0, converted: 0, skipped: {} };
export const accounting = () => account;
export const sabotage = (program, one) => broken(one.text, "a: 1");

/** The suite's own file format (a list of maps of scalars and literal blocks), read without any YAML parser. */
export function entries(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] === "---") lines.shift();
  const out = [];
  for (let i = 0; i < lines.length;) {
    // Some files have an empty line between entries.
    if (lines[i] === "") { i++; continue; }
    const m = /^(- |  )([a-z]+):(?: (.*))?$/.exec(lines[i]);
    if (!m) throw Error("unexpected line " + JSON.stringify(lines[i]));
    if (m[1] === "- ") out.push({});
    const [, , key, value = ""] = m;
    i++;
    if (/^\|\d?$/.test(value)) {
      const block = [];
      for (; i < lines.length && (lines[i] === "" || lines[i].startsWith("    ")); i++) block.push(lines[i].slice(4));
      while (block.at(-1) === "") block.pop();
      out.at(-1)[key] = block.map(l => l + "\n").join("");
    } else out.at(-1)[key] = value === "''" ? "" : value === "null" ? null : value;
  }
  return out;
}
/** ReadMe "Special Characters", as bin/YAMLTestSuite.pm undoes them. */
export const unescape = s => s.replaceAll("␣", " ").replace(/—*»/g, "\t").replaceAll("←", "\r").replaceAll("⇔", "\ufeff")
  .replaceAll("↵", "").replace(/∎\n$/, "");

const number = x => Object.is(x, -0) ? "-0" : String(x);
export function canonical(v) {
  if (v === null || typeof v === "boolean") return String(v);
  if (typeof v === "number") return number(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

/** name, tags, tree and json carry over from the entry before, `fail` does not (bin/YAMLTestSuite.pm). */
export function cases(id, text) {
  // bin/YAMLTestSuite.pm leaves such a file out altogether.
  if (/^- skip: /m.test(text)) return [];
  const list = entries(text);
  let cache = {};
  return list.map((e, n) => {
    const t = cache = { tags: cache.tags, tree: cache.tree, json: cache.json, yaml: cache.yaml, ...e, fail: e.fail !== undefined };
    const name = list.length > 1 ? `${id}/${n}` : id;
    const input = unescape(t.yaml);
    if (t.fail) return { id: name, input, kind: "fail", want: null, refusable: true };
    // Events: "+DOC", "&anchor", "=ALI *a", "<tag>" after a node's opening word.
    const events = unescape(t.tree ?? "").split("\n").map(l => l.trim());
    const documents = events.filter(l => l.startsWith("+DOC")).length;
    const extended = events.some(l => /^=ALI |^(\+MAP|\+SEQ|=VAL)( \{\}| \[\])? (&|<)/.test(l));
    const json = t.json === undefined || t.json === null ? undefined : t.json.trim();
    if (documents > 1) return { id: name, input, kind: "documents", want: null, refusable: true };
    if (json === undefined) return { id: name, input, kind: "no-json", want: null, refusable: true };
    const want = json === "" ? "null" : canonical(JSON.parse(json));
    return { id: name, input, kind: extended ? "tags-anchors" : "value", want, refusable: extended };
  });
}

export function convert(dir, { limit }) {
  const src = join(dir, "suite/src");
  const files = readdirSync(src).filter(f => f.endsWith(".yaml")).sort().map(f => [f.slice(0, -5), readFileSync(join(src, f), "utf8")]);
  // What the source holds, counted from the files: every entry, those of a skipped file too.
  const total = files.reduce((n, [, text]) => n + entries(text).length, 0);
  const rows = files.flatMap(([id, text]) => cases(id, text));
  console.error("yaml cases by kind:", JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.kind)).map(([k, v]) => [k, v.length]))));
  const list = rows.slice(0, limit).map(r => ({ id: r.id, ...document(Buffer.from(r.input)), want: r.want, dates: [], refusable: r.refusable }));
  account = { source: total, converted: list.length, skipped: {
    ...(total > rows.length && { "marked skip upstream": total - rows.length }),
    ...(rows.length > list.length && { "--limit": rows.length - list.length }),
  } };
  return [{ id: "yaml", files: { "main.ts": source("yaml") }, inputs: inputs("cases", list) }];
}

export function selfTest() {
  const list = cases("X", "---\n- name: a\n  yaml: |\n    a:␣——»1\n  tree: |\n    +STR\n     +DOC\n      +MAP\n  json: |\n    {\"b\":[1,null],\"a\":\"x\"}\n\n- fail: true\n  yaml: |\n    ]∎\n");
  if (list.length !== 2 || list[0].input !== "a: \t1\n" || list[0].want !== '{"a":"x","b":[1,null]}' || list[0].kind !== "value") throw Error("yaml converter " + JSON.stringify(list));
  if (list[1].kind !== "fail" || list[1].input !== "]" || list[1].want !== null) throw Error("yaml converter, fail case");
  const anchored = cases("Y", "---\n- yaml: |\n    &a x\n  tree: |\n     +DOC\n      =VAL &a :x\n  json: |\n    \"x\"\n");
  if (anchored[0].kind !== "tags-anchors") throw Error("anchors not seen");
  let refused = false;
  try { entries("---\n- yaml: |\n  nonsense\n"); } catch { refused = true; }
  if (!refused) throw Error("a damaged file was accepted");
  if (entries("---\n- json: null\n\n- yaml: x\n").length !== 2) throw Error("an empty line between entries");
}
