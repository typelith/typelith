// `lith --version` of the built native lith (bin/lith.ts, src/version.ts).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { rustTriple } from "../../compiler/src/util/target.ts";

test("lith --version says the release of the prefix that runs and the target", t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "lith-version-"));
  t.after(() => tmp.remove());
  const dir = realpathSync(tmp.path), triple = rustTriple(process.platform, process.arch), exe = process.platform === "win32" ? ".exe" : "";
  const write = (path, value) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), JSON.stringify(value)); };
  mkdirSync(join(dir, "project"));
  const env = { ...process.env, LITH_DATA_DIR: join(dir, "data"), LITH_HOME: undefined, LITH_TOOLCHAIN: undefined };
  const said = (binary, args, extra = {}) => {
    const r = spawnSync(binary, args, { cwd: join(dir, "project"), env: { ...env, ...extra }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  // the lith of this checkout
  for (const form of ["--version", "version"]) assert.equal(said(nativeLith(), [form]), `lith (checkout) ${triple}\n`);
  mkdirSync(join(dir, "bare"));
  assert.equal(said(nativeLith(), ["--version"], { LITH_HOME: join(dir, "bare") }), `lith (unknown version) ${triple}\n`);
  write("named/share/lith/release.json", { version: "1.2.3" });
  assert.equal(said(nativeLith(), ["--version"], { LITH_HOME: join(dir, "named") }), `lith 1.2.3 ${triple}\n`);
  // a project that pins another version is told that one
  const pinned = join(dir, "data/toolchains/9.9.9/bin/lith" + exe);
  mkdirSync(dirname(pinned), { recursive: true });
  copyFileSync(nativeLith(), pinned);
  chmodSync(pinned, 0o755);
  write("data/toolchains/9.9.9/share/lith/release.json", { version: "9.9.9" });
  write("project/package.json", { lith: { toolchain: "9.9.9" } });
  assert.equal(said(nativeLith(), ["--version"]), `lith 9.9.9 ${triple}\n`);
});
