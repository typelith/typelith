// The expected-reject list tests/expect-reject.txt: corpus programs the frontend rejects under the subset.
//
// File format: a `# guarded: <code…>` line lists the governed subset codes; every other non-comment line is `<program> <code> <approved|pending>`,
// where `pending` means awaiting review. Checked both ways (checkExpectReject):
//   - an approved entry: when the program runs it must be rejected with that code;
//   - any program that ran and was rejected with a governed code must have (program, code) in the list (approved or pending): an unlisted one is a new rejection.

import { readFileSync } from "node:fs";

export function readExpectReject(file) {
  const guarded = new Set();
  const entries = [];
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const g = /^#\s*guarded:\s*(.*)$/.exec(raw);
    if (g) {
      for (const c of g[1].trim().split(/\s+/)) if (c) guarded.add(c);
      continue;
    }
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [name, code, ref] = line.split(/\s+/);
    if (!name || !code || !ref) throw new Error(`${file}: a line must be <program> <code> <approved|pending>: ${raw}`);
    entries.push({ name, code, ref, pending: ref === "pending" });
  }
  return { guarded, entries };
}

/**
 * results: [{ name, codes }] (codes = the diagnostic codes of a rejected program, empty when it passed).
 * Returns { violations: string[], pending: number }: non-empty violations means mismatch.
 */
export function checkExpectReject(spec, results) {
  const ran = new Map(results.map((r) => [r.name, new Set(r.codes)]));
  const listed = new Set(spec.entries.map((e) => `${e.name} ${e.code}`));
  const violations = [];
  for (const e of spec.entries) {
    if (e.pending || !ran.has(e.name)) continue;
    if (!ran.get(e.name).has(e.code)) violations.push(`${e.name}: the list requires rejection with ${e.code} which did not happen`);
  }
  for (const [name, codes] of ran) {
    for (const c of codes) {
      if (spec.guarded.has(c) && !listed.has(`${name} ${c}`)) violations.push(`${name}: rejected with ${c} but not in the expected-reject list`);
    }
  }
  return { violations, pending: new Set(spec.entries.filter((e) => e.pending && ran.has(e.name)).map((e) => e.name)).size };
}

const COMPILER_CRASH_CATEGORIES = new Set(["fe-crash", "fe-timeout", "ice", "llvm", "backend-crash", "tool-error", "tool-timeout"]);

/**
 * Evaluates `expect-reject.txt`, `known-red.txt`, and unlisted/pending compiler crashes across `corpus-run` results,
 * ensuring `not-run` entries in `expect-reject` / `known-red` (unless skipped solely for missing `lith-intl-datagen`)
 * and compiler ICEs on unlisted / pending tests are never silently ignored.
 */
export function evaluateCorpusLists({ expectSpec, knownRed, listed, results, hasIntlDatagen = true }) {
  const regressions = [];
  const expectNames = new Set(expectSpec.entries.map((e) => e.name));
  const isIntlSkip = (r) => r.category === "not-run" && !hasIntlDatagen && typeof r.detail === "string" && r.detail.includes("lith-intl-datagen");
  const expect = checkExpectReject(
    expectSpec,
    results.filter((r) => r.category !== "not-run").map((r) => ({ name: r.name, codes: r.category === "fe-reject" ? (r.diags ?? []).map((d) => d.code) : [] })),
  );
  for (const v of expect.violations) regressions.push(`expect-reject  ${v}`);
  for (const r of results) {
    if (r.category === "not-run") {
      if (isIntlSkip(r)) continue;
      if (expectNames.has(r.name)) regressions.push(`expect-reject  ${r.name}: NOT RUN (${r.detail ?? "not-run"})`);
      if (knownRed.has(r.name)) regressions.push(`known-red  ${r.name}: NOT RUN (${r.detail ?? "not-run"})`);
      continue;
    }
    if (knownRed.has(r.name)) {
      if (r.category === "pass") regressions.push(`known-red  ${r.name}: passes now, move it to tests/pass-dev.txt`);
      else if (r.category !== "wrong-output") regressions.push(`known-red  ${r.name}: ${r.category} ${r.bucket ?? r.detail ?? ""} (the registered reason is different output)`);
      continue;
    }
    if (!listed.has(r.name) && COMPILER_CRASH_CATEGORIES.has(r.category)) {
      regressions.push(`${r.name}: ${r.category} ${r.bucket ?? r.detail ?? ""}`);
    }
  }
  return regressions;
}
