// Pinned per-suite totals (tests/corpus-ext/expected-totals.json) so a silently dropped vector, program or
// upstream file fails the run instead of shrinking the denominator. Pure data checks, no toolchain needed; the WPT
// runner (tests/wpt/temporal/run-corpus.mjs) calls this before every run and --check mode.
//   node tools/corpus/corpus-ext-totals.mjs        exit 0 clean, 1 on any mismatch (problems on stderr)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const classes = ["valid", "invalid", "acceptable"];
const read = path => JSON.parse(readFileSync(path, "utf8"));
const ids = path => new Set(readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => l.split(" ")[0]));
const callIds = path => new Set([...readFileSync(path, "utf8").matchAll(/^console\.log\((\d+), /gm)].map(m => m[1]));
const programs = dir => existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".ts") && !f.endsWith(".d.ts")) : [];

export function checkTotals(lab = resolve(import.meta.dirname, "../..")) {
  const problems = [];
  const totals = read(join(lab, "tests/corpus-ext/expected-totals.json"));
  const wyche = totals.wycheproof;
  if (!wyche?.files) return ["expected-totals.json has no wycheproof section"];
  const web = join(lab, "tests/wpt/webcrypto");
  const sources = read(join(web, "sources.json"));
  if (wyche.revision !== sources.revision) problems.push(`wycheproof revision ${wyche.revision} != sources.json ${sources.revision}`);
  const expectedPrograms = new Set();
  for (const [file, m] of Object.entries(wyche.files)) {
    if (m.sha256 !== sources.sha256[file]) problems.push(`${file}: manifest sha256 differs from sources.json`);
    let accounted = 0;
    // valid / invalid are one program each; acceptable is one program per Wycheproof flag (m.acceptableBy).
    const stems = [["valid", "wyche-" + file, m.executed.valid], ["invalid", "wyche-" + file + "-invalid", m.executed.invalid],
      ...Object.entries(m.acceptableBy ?? {}).map(([flag, n]) => ["acceptable", "wyche-" + file + "-acceptable-" + flag, n])];
    const bySplit = Object.values(m.acceptableBy ?? {}).reduce((a, b) => a + b, 0);
    if (bySplit !== m.executed.acceptable) problems.push(`${file}: acceptableBy sums to ${bySplit}, executed.acceptable is ${m.executed.acceptable}`);
    for (const cls of classes) accounted += (cls === "acceptable" ? m.executed.acceptable : 0) + (m.unsupportedByApi?.[cls] ?? 0) + (cls === "acceptable" ? 0 : m.executed[cls]);
    for (const [cls, stem, want] of stems) {
      const ts = join(web, stem + ".ts"), exp = join(web, stem + ".expected");
      if (!want) {
        if (existsSync(ts) || existsSync(exp)) problems.push(`${stem}: manifest executes 0 ${cls} vectors but the program exists`);
        continue;
      }
      expectedPrograms.add(stem + ".ts");
      if (!existsSync(ts) || !existsSync(exp)) { problems.push(`${stem}: program or .expected missing (${want} ${cls} vectors dropped)`); continue; }
      const got = ids(exp), called = callIds(ts);
      if (got.size !== want) problems.push(`${stem}: ${got.size} vectors in .expected, manifest pins ${want}`);
      if (called.size !== want) problems.push(`${stem}: ${called.size} vectors in the program, manifest pins ${want}`);
      for (const id of got) if (!called.has(id)) problems.push(`${stem}: vector ${id} has an answer but no call`);
    }
    if (accounted !== m.numberOfTests) problems.push(`${file}: executed + unsupported = ${accounted}, upstream has ${m.numberOfTests}`);
  }
  for (const f of programs(web).filter(f => f.startsWith("wyche-")))
    if (!expectedPrograms.has(f)) problems.push(`${f}: Wycheproof program not in the manifest`);
  // WPT programs per directory and the vendored URL data.
  for (const [dir, n] of Object.entries(totals.wptPrograms ?? {})) {
    const got = programs(join(lab, "tests/wpt", dir)).filter(f => !f.startsWith("wyche-")).length;
    if (got !== n) problems.push(`tests/wpt/${dir}: ${got} programs, manifest pins ${n}`);
  }
  for (const [name, n] of Object.entries(totals.wptUrl ?? {})) {
    const data = read(join(lab, "tests/wpt/url", name + ".json"));
    const got = Array.isArray(data) ? data.length : Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
    if (JSON.stringify(got) !== JSON.stringify(n)) problems.push(`tests/wpt/url/${name}.json: ${JSON.stringify(got)}, manifest pins ${JSON.stringify(n)}`);
  }
  return problems;
}

/** Vectors a program is pinned to run (distinct ids in its .expected), for the per-suite summaries. */
export const vectorsOf = expectedFile => ids(expectedFile).size;

if (import.meta.main) {
  const problems = checkTotals();
  for (const p of problems) console.error("totals:", p);
  console.log(problems.length ? `totals: ${problems.length} problem(s)` : "totals: all pinned suite totals match");
  process.exitCode = problems.length ? 1 : 0;
}
