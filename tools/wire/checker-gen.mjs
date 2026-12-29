// The two sides of crates/lith-checker/api.txt: the exports of the native module and the typed functions of the front end; and the
// constants of the syntax kinds and flags that the front end names. A step of tools/gen.mjs. Only the values of the constants need Rust:
// the archive does not compile when one is wrong.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "../..");
const CRATE = "crates/lith-checker", FRONT = "packages/compiler/src/fe/checker";
const HANDLES = new Set(["Node", "Type", "Sym", "Sig", "Index", "Flow"]);
const RUST = { Node: "Node", Type: "Type", Sym: "Symbol", Sig: "Signature", Index: "IndexInfo", Flow: "FlowNode" };
const snake = (s) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

function apiFiles() {
  const rust = [], ts = [];
  for (const line of readFileSync(join(root, "crates/lith-checker/api.txt"), "utf8").split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(read|ask|list|asks|text|asktext) (\w+)\((.*?)\): (\w+) = (.*)$/.exec(line);
    if (m === null) throw new Error("api.txt: " + line);
    const [, kind, name, args, ret, expr] = m;
    const params = args === "" ? [] : args.split(", ").map((a) => a.split(": "));
    const checker = kind.startsWith("ask");
    const fast = !kind.endsWith("text") && !params.some(([, t]) => t === "string");
    const rustParams = params.map(([n, t]) => `${n}: ${t === "string" ? "&str" : "u32"}`);
    const bind = params.filter(([, t]) => HANDLES.has(t)).map(([n, t]) => `let ${n}: P<${RUST[t]}> = p(${n}); `).join("");
    const attrs = `#[lith::export]${fast ? " #[lith::fast]" : ""}${fast && !checker ? " #[lith::inlinable]" : ""} pub fn `;
    const head = checker ? ["x: f64", ...rustParams] : rustParams;
    const ctx = checker && /\bc\b/.test(expr) ? "let c = cx(x); " : "";
    const id = snake(name);
    if (kind === "list") {
      rust.push(`${attrs}${id}_count(${head.join(", ")}) -> u32 { ${bind}${expr}.len() as u32 }`);
      rust.push(`${attrs}${id}_at(${[...head, "i: u32"].join(", ")}) -> u32 { ${bind}h(${expr}[i as usize]) }`);
    } else if (kind === "asks") {
      rust.push(`${attrs}${id}(${head.join(", ")}) -> u32 { ${ctx}${bind}let l = ${expr}; out(x, l) }`);
    } else if (kind.endsWith("text")) {
      rust.push(`${attrs}${id}(${head.join(", ")}) -> String { ${ctx}${bind}${expr}.to_string() }`);
    } else rust.push(`${attrs}${id}(${head.join(", ")}) -> u32 { ${ctx}${bind}${expr}.word() }`);
    const tsParams = [...(checker ? ["c: Checker"] : []), ...params.map(([n, t]) => `${n}: ${t}`)].join(", ");
    const pass = [...(checker ? ["c"] : []), ...params.map(([n]) => n)].join(", ");
    if (kind === "list") {
      ts.push(`export function ${name}(${tsParams}): ${ret}[] {\n  const out: ${ret}[] = [];\n  for (let i = 0, count = q.${name}Count(${pass}); i < count; i++) out.push(q.${name}At(${pass}, i) as ${ret});\n  return out;\n}`);
    } else if (kind === "asks") {
      ts.push(`export function ${name}(${tsParams}): ${ret}[] {\n  const out: ${ret}[] = [];\n  for (let i = 0, n = q.${name}(${pass}); i < n; i++) out.push(q.outAt(c, i) as ${ret});\n  return out;\n}`);
    } else {
      const call = `q.${name}(${pass})`;
      ts.push(`export const ${name} = (${tsParams}): ${ret} => ${ret === "boolean" ? call + " !== 0" : HANDLES.has(ret) ? call + " as " + ret : call};`);
    }
  }
  return [[CRATE + "/src/api.gen.rs", `// AUTO-GENERATED from tools/wire/checker-gen.mjs and api.txt; do not edit.\n${rust.join("\n")}\n`],
[FRONT + "/checker.gen.ts", `// AUTO-GENERATED from tools/wire/checker-gen.mjs and crates/lith-checker/api.txt; do not edit.
// Handles into the arena of the checker in this process; 0 is none. A handle of one kind is not one of another.
import * as q from "lith:native:checker";

declare const NODE: unique symbol, TYPE: unique symbol, SYM: unique symbol, SIG: unique symbol, INDEX: unique symbol, FLOW: unique symbol, CHECKER: unique symbol;
export type Node = number & { readonly [NODE]: true };
export type Type = number & { readonly [TYPE]: true };
export type Sym = number & { readonly [SYM]: true };
export type Sig = number & { readonly [SIG]: true };
export type Index = number & { readonly [INDEX]: true };
export type Flow = number & { readonly [FLOW]: true };
/** A checker that this thread holds. */
export type Checker = number & { readonly [CHECKER]: true };

${ts.join("\n")}
`]];
}

const PREFIX = { K: "Kind", TF: "TypeFlags", OF: "ObjectFlags", SF: "SymbolFlags", NF: "NodeFlags", MF: "ModifierFlags", EF: "ElementFlags", GF: "SignatureFlags", FF: "FlowFlags", UF: "FunctionFlags" };

/** The names of constants in the sources of the front end. */
function usedConstants(dir = join(root, FRONT), used = new Set()) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) usedConstants(f, used);
    else if (!e.name.includes(".gen.")) for (const [w] of readFileSync(f, "utf8").matchAll(/\b(?:K|[TOSNMEGFU]F)_[A-Z]\w*/g)) used.add(w);
  }
  return used;
}

function flagFiles(names, values) {
  const row = (w) => { const at = w.indexOf("_"), of = PREFIX[w.slice(0, at)]; return `    ("${w}", ${of}::${w.slice(at + 1)}${of === "Kind" ? " as u32" : ".bits()"}, ${values.get(w) ?? 0}),`; };
  return [[CRATE + "/src/flags.gen.rs", `// AUTO-GENERATED from tools/wire/checker-gen.mjs; do not edit.
use tsrs_ast::{FlowFlags, FunctionFlags, Kind, ModifierFlags, NodeFlags, SymbolFlags};
use tsrs_checker::{ElementFlags, ObjectFlags, SignatureFlags, TypeFlags};

/// The name, the value here, and the value in packages/compiler/src/fe/checker/flags.gen.ts.
#[rustfmt::skip]
pub const ROWS: &[(&str, u32, u32)] = &[
${names.map(row).join("\n")}
];
`], [FRONT + "/flags.gen.ts", `// AUTO-GENERATED from tools/wire/checker-gen.mjs; do not edit.\n${names.map((w) => `export const ${w} = ${values.get(w) ?? 0};\n`).join("")}`]];
}

/** The generated files by their paths. `check`: compiles nothing. Else Rust is asked for the values when a name is new, or always with `explicit`. */
export async function checkerFiles({ explicit = false, check = false } = {}) {
  const names = [...usedConstants()].sort();
  let values = new Map([...readFileSync(join(root, FRONT, "flags.gen.ts"), "utf8").matchAll(/^export const (\w+) = (\d+);$/gm)].map(([, name, value]) => [name, Number(value)]));
  if (!check && (explicit || names.some((w) => !values.has(w)))) {
    const { emit } = await import("../lib/generated.mjs");
    for (const [file, text] of flagFiles(names, values)) if (file.endsWith(".rs")) emit(join(root, file), text, false);
    execFileSync("bash", ["tsrs/prepare.sh"], { cwd: root, stdio: ["ignore", 2, 2] });
    const out = execFileSync("cargo", ["run", "--quiet", "--locked", "--no-default-features", "--example", "constants"], { cwd: join(root, CRATE), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    values = new Map(out.trimEnd().split("\n").map((line) => { const [name, value] = line.split(" "); return [name, Number(value)]; }));
  }
  return new Map([...apiFiles(), ...flagFiles(names, values)]);
}
