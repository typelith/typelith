// The suites of Node test files. Each file is a process and reports a summary of its own, and every skip needs a reason that
// this machine accounts for (test-results.mjs), so that no file vanishes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { outputsBuilt } from "../../build/package-outputs.mjs";
import { nativeLith } from "../../lib/native-lith.mjs";
import { runNodeFiles } from "../node-files.mjs";
import { shardGroups, timeWeights } from "../shard.mjs";
import { groupsOf } from "../test-files.mjs";
import { redsText } from "../test-reds.mjs";
import { atWidth, root, run, script, widthEnv } from "./shared.mjs";

export function nodeFiles(files, workers, { env, pattern, limitMs } = {}) {
  const r = runNodeFiles(root, files, { workers, env, pattern, limitMs });
  if (r.error) return { ok: false, why: `cannot run node: ${r.error.message}` };
  const reds = redsText(r.reds);
  return { ok: r.status === 0, status: r.status, why: `exit code ${r.status}${reds ? `; ${reds}` : ""}`, notRunTests: r.notRun };
}

/** These type check against the declarations that the build of the Lapis packages writes. */
export const LAPIS_PROJECTS = ["packages/lapis/test/ui/tsconfig.json", "packages/lapis-editor/tsconfig.json", "packages/camera/tsconfig.json"];
const LAPIS_BUILT = /^packages\/(?:lapis|lapis-compiler|lapis-primitives|lapis-kit|lapis-capability-types|i18n|os-tester|loro|lapis-editor|camera)\/|e2e-(?:app-)?lapis/;
export const needsLapisBuild = file => LAPIS_BUILT.test(file);

/** Everything the files start with, before the first: a test that needs a build would make it with one job. */
function prepare(files, suite) {
  const generated = run(process.execPath, [join(root, "tools/gen.mjs"), "--only", "rt,dts"]);
  if (!generated.ok) return { ...generated, why: `tools/gen.mjs --only rt,dts: ${generated.why}` };
  if (suite.needs.includes("lith")) {
    // their sources enter the stamp of lith, so they come first
    const built = outputsBuilt(root) ? generated : script("tools/build/package-outputs.mjs");
    if (!built.ok) return built;
    if (process.env.LITH_STALE_ARCHIVES !== "fail") nativeLith();
  }
  if (files.some(needsLapisBuild)) for (const project of LAPIS_PROJECTS) {
    const types = run(process.execPath, [join(root, "node_modules/typescript7/bin/tsc"), "-p", project]);
    if (!types.ok) return types;
  }
}

/** The files of `suite` that are in `files`, or in the part of them that `shard` is. */
export function runTests({ suite, files, shard, workers }) {
  let groups = suite.single ? [{ files, alone: true }] : groupsOf(files);
  if (shard) {
    const times = JSON.parse(readFileSync(join(root, "tools/gates/test-times.json"), "utf8"));
    const mine = new Set(shardGroups(groups, timeWeights(times), shard));
    groups = groups.map(group => ({ ...group, files: group.files.filter(file => mine.has(file)) }));
  }
  // files that need no build have no archives to compare with the sources, whatever words are in what they import (archive-seen.mjs); the
  // check `inputs` refuses one that links programs all the same
  const built = suite.needs.includes("runtime") ? {} : { LITH_ARCHIVES_CHECKED: root };
  const chosen = groups.flatMap(({ files }) => files);
  if (!chosen.length) return { ok: false, why: "no Node test file selected" };
  const failed = atWidth(workers, () => prepare(chosen, suite));
  if (failed) return failed;
  // each group also runs after a red one: a known red must not hide that the others never ran
  const results = groups.filter(({ files }) => files.length).map(({ files, alone }) => [files, alone ? nodeFiles(files, 1, { env: { ...widthEnv(workers), ...built }, limitMs: suite.limitMs }) : nodeFiles(files, workers, { env: built, limitMs: suite.limitMs })]);
  const bad = results.filter(([, r]) => !r.ok), counts = results.map(([, r]) => r.notRunTests).filter(Boolean);
  const notRunTests = counts.length ? Object.fromEntries(Object.keys(counts[0]).map(kind => [kind, counts.reduce((sum, count) => sum + count[kind], 0)])) : undefined;
  return { ...(bad[0] ?? results[0])[1], notRunTests, why: bad.map(([, r]) => r.why).join("; ") };
}
