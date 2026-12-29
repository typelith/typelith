// Syntax / early-error negatives go through the REAL Lith front end (`lith check`: the checker, then the t0..t6 passes
// and the regex literal scanner behind TSS1037), as subset.mjs. The checker alone is not evidence about lith. No moduleDetection is forced: a Script test stays a Script. Per ECMA-262 / test262, a
// negative test without `onlyStrict` must be rejected in sloppy AND strict mode, so it runs as two files; an `onlyStrict`
// test runs once, with the "use strict" directive the test262 harness would prepend. Only syntax / early-error codes
// count: a rejection for a type error, an unresolved harness name or a subset limitation proves nothing.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { locateLith, lithCheck } from "../corpus/lith.mjs";
import { pooled } from "../corpus/program.mjs";
import { root, out } from "./sources.mjs";

/** TS parser errors, duplicate / redeclared bindings and use-before-declaration (early errors), plus lith's regex literal check. */
export const SYNTAX_CODE = /^(?:TS(?:1\d{3}|2300|2393|2448|2451|2528)|TSS1037)$/;

export function variantsOf(cases) {
  return cases.flatMap(([id, c]) => {
    const { body, strictOnly = false } = typeof c === "string" ? { body: c } : c;
    return (strictOnly ? ["strict"] : ["sloppy", "strict"]).map(variant =>
      ({ id, variant, text: variant === "strict" ? '"use strict";\n' + body : body }));
  });
}

/** One verdict per case from its variants' front-end results: pass only when every variant is rejected with a syntax code. */
export function verdicts(variants, results) {
  const byId = new Map();
  variants.forEach((v, i) => {
    const r = results[i];
    const row = byId.get(v.id) ?? { id: v.id, category: "pass", code: undefined };
    byId.set(v.id, row);
    if (row.category !== "pass") return;
    if (r.outcome === "crash") { row.category = "frontend-error"; row.code = v.variant + ": " + r.error; return; }
    const syntax = r.outcome === "rejected" && r.diags.find(d => SYNTAX_CODE.test(d.code));
    if (!syntax) {
      row.category = "missing-syntax-rejection";
      row.code = v.variant + ": " + (r.outcome === "rejected" ? r.diags.map(d => d.code).join(",") : "accepted");
    } else row.code ??= syntax.code;
  });
  return [...byId.values()];
}

export async function negatives(cases, jobs = 1) {
  if (!cases.length) return [];
  mkdirSync(out, { recursive: true });
  const lith = locateLith();
  if (lith.problem !== undefined) throw Error(lith.problem);
  const variants = variantsOf(cases);
  const dir = mkdtempSync(join(out, "negative-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"probe"}\n');
    const files = variants.map((v, i) => {
      const file = join(dir, i + ".ts");
      writeFileSync(file, v.text);
      return file;
    });
    const results = await pooled(files, jobs, file => lithCheck(lith, file));
    return verdicts(variants, results);
  } finally { rmSync(dir, { recursive: true }); }
}

if (import.meta.main) {
  const rows = await negatives(JSON.parse(readFileSync(join(out, "negative.json"))), Number(process.env.LITH_MAX_JOBS ?? 4));
  const fail = rows.filter(r => r.category !== "pass");
  for (const row of fail) console.error(row.category, row.id, row.code ?? "");
  console.log("PASS", rows.length - fail.length, "FAIL", fail.length);
  if (fail.length) process.exitCode = 1;
}
