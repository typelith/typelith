// A Worker whose module imports nothing but an installed package (no lith:worker, no promise anywhere in it) ends and tells
// its parent, in dev and in release.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

// @requires-archives
import { runLith } from "./support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const FILES = {
  "package.json": JSON.stringify({ name: "worker-package", type: "module", dependencies: { summing: "1.0.0" } }),
  "tsconfig.json": JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"] },
    files: ["main.ts"],
  }),
  "node_modules/summing/package.json": JSON.stringify({ name: "summing", version: "1.0.0", type: "module", exports: "./index.ts" }),
  "node_modules/summing/index.ts": "export function sum(xs: number[]): number { let n = 0; for (const x of xs) n += x; return n; }\n",
  "worker.ts": 'import { sum } from "summing";\nif (sum([1, 2, 3]) !== 6) throw new Error("sum");\n',
  "main.ts": 'import { Worker } from "lith:worker";\nconst w = new Worker(new URL("./worker.ts", import.meta.url));\n' +
    'w.on("error", () => { console.log("error"); });\nw.on("exit", (code: unknown) => { console.log("exit " + String(code)); });\n',
};

for (const mode of ["dev", "release"]) test(`a Worker that imports only a package ends (${mode})`, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lith-worker-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const out = join(root, "app");
  const build = await runLith(["build", "--project", join(root, "tsconfig.json"), `--${mode}`, "-o", out]);
  assert.equal(build.code, 0, build.output);
  const run = spawnSync(out, [], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.stdout, "exit 0\n", run.error?.code === "ETIMEDOUT" ? "the Worker is still running after 20 s" : `${run.error ?? ""}${run.stderr}`);
  assert.equal(run.status, 0);
});
