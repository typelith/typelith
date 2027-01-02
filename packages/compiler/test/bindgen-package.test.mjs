import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runBindgen } from "../src/bindgen/cli.ts";
test("the package exposes streaming Source and asynchronous-only Lease to host wrappers", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-contract-"));
  const dir = tmp.path;
  runBindgen({ join, resolvePath: p => p, exists: existsSync, readFile: readFileSync, stdout() {}, compilerSrc: resolve(import.meta.dirname, "../src"),
    mkdirp: path => mkdirSync(path, { recursive: true }), writeFile: writeFileSync,
  }, ["ir", join(import.meta.dirname, "../../../tests/bindgen/demo.json"), "--roots", "Camera", "--package", "-o", dir]);
  const host = join(dir, "src/host/loopback.ts");
  mkdirSync(dirname(host));
  const code = `import type { Lease, Source, Feed } from "../gen/loopback.gen.js";
export async function read(source: Source, items: Feed<string>, signal: AbortSignal) {
  await using lease: Lease = items;
  const stream: ReadableStream<Uint8Array> = await source.openStream({ signal });
  return stream;
}`;
  const args = [resolve(import.meta.dirname, "../../../node_modules/typescript7/bin/tsc"), "--ignoreConfig",
    "--noEmit", "--strict", "--target", "esnext", "--module", "esnext", "--moduleResolution", "bundler", host];
  writeFileSync(host, code);
  execFileSync(process.execPath, args);
  writeFileSync(host, code.replace("await using", "using"));
  const bad = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.notEqual(bad.status, null, bad.signal);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /TS2850/);
});
