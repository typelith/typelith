// The suites that need Lean. Without `lake` they do not run, which is no pass.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { gateResultOf } from "../../../formal/budget.mjs";
import { orNotRun, root, run, script } from "./shared.mjs";

export function missingLake() {
  if (spawnSync("lake", ["--version"], { stdio: "ignore" }).error?.code === "ENOENT") return { ok: false, notRun: true, why: "missing lake: this machine has no Lean" };
}

export const suites = {
  "lean/proofs": () => {
    const missing = missingLake();
    if (missing) return missing;
    const r = spawnSync("bash", ["formal/check.sh"], { cwd: root, stdio: "inherit" });
    return r.error ? { ok: false, why: `cannot run bash: ${r.error.message}` } : gateResultOf(r.status);
  },
  "lean/admission": () => missingLake() ?? orNotRun(run("bash", ["formal/canaries/guard.sh"])),
  "lean/types": () => {
    const missing = missingLake();
    if (missing) return missing;
    // It asks a program of the model, which the proofs leave behind only on the machine that ran them
    const model = spawnSync("lake", ["build", "lith-formal-gen"], { cwd: join(root, "formal"), stdio: "inherit" });
    return model.status === 0 ? script("tools/corpus/check-corpus.mjs", ["--compare-typs"]) : { ok: false, why: `lake build lith-formal-gen: exit code ${model.status}` };
  },
};
