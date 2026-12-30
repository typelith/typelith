// A few programs of the corpus, compiled with a cache of which every hit is compiled again and compared.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { root } from "./shared.mjs";

const PROGRAMS = "awfy/json,own/this-probes,own/wpt-streams,own/unit-migrations/mir-emit";

export const suites = {
  "compiler/cache-verify": async ({ threads }) => {
    const env = { ...process.env, LITH_VERIFY_MIR: "1", LITH_VERIFY_HIR: "1", LITH_CACHE_VERIFY: "1" }, bad = [];
    // side by side: four programs each, and neither fills the lease alone. Their output stays in one piece
    await Promise.all([["dev"], ["release", "--release"]].map(async ([mode, ...extra]) => {
      const r = await promisify(execFile)(process.execPath, ["--no-warnings", join(root, "tools/corpus-run.mjs"), ...extra, "--check", "--only", PROGRAMS, "--jobs", String(threads)],
        { cwd: root, env, maxBuffer: 64 << 20 }).catch(error => error);
      process.stdout.write(r.stdout ?? "");
      process.stderr.write(r.stderr ?? "");
      if (r instanceof Error) bad.push({ code: r.code, why: `${mode}: ${typeof r.code === "number" ? `exit code ${r.code}` : r.message}` });
    }));
    if (!bad.length) return { ok: true, why: "" };
    const notRun = bad.every(({ code }) => code === 2);
    return { ok: false, notRun, why: notRun ? "missing tools, see the output above" : bad.map(({ why }) => why).sort().join("; ") };
  },
};
