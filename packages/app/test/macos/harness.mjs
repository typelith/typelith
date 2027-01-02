import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nativeLith } from "../../../../tools/lib/native-lith.mjs";

export const mac = { skip: process.platform !== "darwin" && "requires macOS", timeout: 600000 };

export function privateHome(dir) {
  // Foundation uses CFFIXED_USER_HOME for Application Support and Caches.
  const env = { ...process.env, HOME: dir, CFFIXED_USER_HOME: dir, TMPDIR: dir + "/" };
  delete env.APP_SANDBOX_CONTAINER_ID;
  return env;
}

export function build(dir, main, extraLib = []) {
  const exe = join(dir, "probe");
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../../tsconfig/tsconfig.json"),
    compilerOptions: {
      module: "NodeNext", allowImportingTsExtensions: true, noEmit: true,
      customConditions: ["typelith", "lith"], lib: ["esnext", "lith.web", "lith", ...extraLib],
    },
    files: [main],
  }));
  const result = spawnSync(nativeLith(), ["build", "--project", project, "-o", exe], { encoding: "utf8", timeout: 480000 });
  assert.equal(result.status, 0, result.stdout + result.stderr + (result.error ?? ""));
  return exe;
}

export function run(exe, env, args = []) {
  const result = spawnSync(exe, args, { env, cwd: env.TMPDIR, encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 0, result.stdout + result.stderr + (result.error ?? ""));
  return result.stdout.trimEnd().split("\n");
}
