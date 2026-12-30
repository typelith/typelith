// Writes what each suite and each Node test file took on Linux x64 into tools/gates/test-times.json, by which plan.mjs packs the jobs.
// Run by hand when the summary of a run says that jobs took much more or less than was planned; the file is committed like any other.
//
//   node tools/ci/times.mjs <run id of daily.yml>          needs gh
//   node tools/ci/times.mjs --from <directory>             the results of a run, already there
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SUITES } from "../gates/catalogue.mjs";
import { nodePlan } from "../gates/test-files.mjs";

const ROOT = resolve(import.meta.dirname, "../.."), FILE = join(ROOT, "tools/gates/test-times.json");

/**
 * Seconds by suite and by test file: those that `outputs`, what the gates printed, say (the shards of a suite are added), else those of
 * `old`. A suite that was red or did not run keeps its old number, and what is not in `ids` or `files` any more goes.
 */
export function timesOf(outputs, old, { ids, files }) {
  const suites = new Map(), incomplete = new Set(), tests = new Map();
  for (const line of outputs.flatMap(text => text.split("\n"))) {
    if (line.startsWith("SUITE ")) {
      const { id, shard, state, seconds } = JSON.parse(line.slice("SUITE ".length)), known = suites.get(id) ?? suites.set(id, new Map()).get(id);
      known.set(shard, seconds);
      if (state !== "PASS") incomplete.add(id);
    } else if (line.startsWith("RESULT ")) {
      const { file, success, ms, tests: count, skipped } = JSON.parse(line.slice("RESULT ".length));
      if (success && count > skipped) tests.set(file, ms / 1000);
    }
  }
  const measured = id => {
    const parts = suites.get(id);
    if (!parts || incomplete.has(id)) return undefined;
    const count = Number([...parts.keys()][0].split("/")[1] ?? 1);
    return parts.size === count ? parts.values().reduce((sum, seconds) => sum + seconds, 0) : undefined;
  };
  const rows = (names, value, digits) => names.toSorted().map(name => [name, value(name) ?? old[name]]).filter(([, seconds]) => seconds !== undefined).map(([name, seconds]) => [name, Number(seconds.toFixed(digits))]);
  return Object.fromEntries([...rows(ids, measured, 0), ...rows(files, file => tests.get(file), 1)]);
}

if (import.meta.main) {
  const [first, second] = process.argv.slice(2);
  if (!first || (first === "--from") !== (second !== undefined)) throw Error("usage: node tools/ci/times.mjs <run id> | --from <directory>");
  using dir = mkdtempDisposableSync(join(tmpdir(), "ci-times-"));
  const from = second ?? dir.path;
  if (!second) execFileSync("gh", ["run", "download", first, "--pattern", "results-linux-x64-*", "--dir", from], { cwd: ROOT, stdio: "inherit" });
  const outputs = readdirSync(from, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8"));
  const old = JSON.parse(readFileSync(FILE, "utf8")), now = timesOf(outputs, old, { ids: SUITES.map(({ id }) => id), files: Object.values(nodePlan(ROOT)).flat() });
  writeFileSync(FILE, JSON.stringify(now, null, 1) + "\n");
  const changed = Object.keys(now).filter(name => now[name] !== old[name]);
  console.log(`${changed.length} of ${Object.keys(now).length} numbers changed`);
  if (!outputs.some(text => /^SUITE /m.test(text))) { console.error("the results name no suite: is this a run of daily.yml, of the last days?"); process.exitCode = 1; }
}
