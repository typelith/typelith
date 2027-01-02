// The scripts of tests/windows and the tests of packages that need Windows. Over SSH: tools/platform-env/winvm-interactive.ps1.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { tracked } from "../tracked.mjs";
import { nodeFiles, sumNotRun } from "./node.mjs";
import { root, script } from "./shared.mjs";

export const suites = {
  "product/windows": () => {
    if (process.platform !== "win32") return { ok: false, notRun: true, why: "runs only on Windows" };
    const scripts = readdirSync(join(root, "tests/windows")).filter(file => file.endsWith(".mjs")).sort().map(file => "tests/windows/" + file);
    const tests = tracked(root).filter(file => /^packages\/[^/]+\/test\/windows[^/]*\.test\.mjs$/.test(file)).sort();
    if (!scripts.length) return { ok: false, why: "no test script in tests/windows" };
    const failed = [], notRun = [], counts = [];
    for (const [file, start] of [...scripts.map(file => [file, () => script(file)]), ...tests.map(file => [file, () => nodeFiles([file], 1)])]) {
      console.log(`\n=== ${file} ===`);
      const r = start();
      if (r.notRunTests) counts.push(r.notRunTests);
      if (r.status === 2) notRun.push(file);
      else if (!r.ok) failed.push(`${file} (${r.why})`);
    }
    const missing = notRun.length ? `NOT RUN: ${notRun.join(", ")}` : "";
    return { ok: !failed.length && !missing, notRun: !failed.length && !!missing, notRunTests: sumNotRun(counts), why: [failed.length ? `failed: ${failed.join(", ")}` : "", missing].filter(Boolean).join("; ") };
  },
};
