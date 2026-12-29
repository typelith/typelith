// Which version of lith runs a command (src/dispatch.ts), and that the built lith does it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { chooseToolchain } from "../src/dispatch.ts";

function setup(t) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "lith-dispatch-"));
  t.after(() => tmp.remove());
  const dir = realpathSync(tmp.path);
  const write = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  const json = (path, value) => write(path, JSON.stringify(value));
  return { dir, write, json };
}

/** `exe`: the running lith, below `dir`; `own`: its version. */
function host(dir, { exe = "data/toolchains/1.0.0/bin/lith", own = "1.0.0", env = {}, cwd = "project/src" } = {}) {
  return {
    env: name => ({ LITH_DATA_DIR: join(dir, "data"), ...env })[name],
    homeDir: join(dir, "home"), cwd: join(dir, cwd), exe: join(dir, exe), exeSuffix: "", join, dirname,
    realpath: path => (existsSync(path) ? realpathSync(path) : undefined),
    read: path => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    versionOf: () => own,
  };
}

test("the nearest pin chooses another installed version, newer or older", t => {
  const { dir, write, json } = setup(t);
  for (const v of ["0.9.0", "1.0.0", "2.0.0"]) write(`data/toolchains/${v}/bin/lith`, v);
  mkdirSync(join(dir, "project/src"), { recursive: true });
  const pin = v => json("project/package.json", { lith: { toolchain: v } });
  const chosen = v => ({ exe: join(dir, `data/toolchains/${v}/bin/lith`), home: join(dir, `data/toolchains/${v}`), version: v });
  assert.equal(chooseToolchain(host(dir), ["build"]), undefined, "no pin");
  for (const v of ["0.9.0", "2.0.0"]) {
    pin(v);
    assert.deepEqual(chooseToolchain(host(dir), ["build"]), chosen(v));
    assert.deepEqual(chooseToolchain(host(dir), ["run", "main.ts", "--", "--lib"]), chosen(v), "--lib of the program is not ours");
    assert.equal(chooseToolchain(host(dir), ["build", "--lib", "x.a"]), undefined);
    assert.equal(chooseToolchain(host(dir), ["build", "--lib=x.a"]), undefined);
  }
  // a package.json without a pin does not hide one above it
  json("project/src/package.json", { name: "inner" });
  assert.deepEqual(chooseToolchain(host(dir), ["build"]), chosen("2.0.0"));
  pin("1.0.0");
  assert.equal(chooseToolchain(host(dir), ["build"]), undefined, "the running version");
  assert.equal(chooseToolchain(host(dir, { exe: "download/bin/lith" }), ["build"]), undefined, "the same version from elsewhere");
});

test("a chosen lith stays, a nested project may pin another, and LITH_HOME set by hand is left alone", t => {
  const { dir, write, json } = setup(t);
  for (const v of ["1.0.0", "2.0.0"]) write(`data/toolchains/${v}/bin/lith`, v);
  mkdirSync(join(dir, "project/src"), { recursive: true });
  json("project/package.json", { lith: { toolchain: "2.0.0" } });
  const env = { LITH_HOME: join(dir, "data/toolchains/2.0.0"), LITH_TOOLCHAIN: "2.0.0" };
  const two = host(dir, { exe: "data/toolchains/2.0.0/bin/lith", own: "2.0.0", env });
  assert.equal(chooseToolchain(two, ["build"]), undefined, "no loop");
  json("project/src/package.json", { lith: { toolchain: "1.0.0" } });
  assert.equal(chooseToolchain(two, ["build"]).version, "1.0.0");
  assert.equal(chooseToolchain(host(dir, { env: { LITH_HOME: "/somewhere" } }), ["build"]), undefined);
  // another lith, started below a chosen one without a pin of its own, stays with the chosen version
  const other = host(dir, { cwd: "elsewhere", env });
  assert.equal(chooseToolchain(other, ["build"]).version, "2.0.0");
});

test("a missing version is said; `toolchain` runs here so that it can install it", t => {
  const { dir, json } = setup(t);
  mkdirSync(join(dir, "project/src"), { recursive: true });
  json("project/package.json", { lith: { toolchain: "3.0.0" } });
  assert.throws(() => chooseToolchain(host(dir), ["build"]), /toolchains\/3\.0\.0\/bin\/lith does not exist\. Run lith toolchain prepare/);
  assert.equal(chooseToolchain(host(dir), ["toolchain", "prepare"]), undefined);
  json("project/package.json", { lith: { toolchain: "../bad" } });
  assert.throws(() => chooseToolchain(host(dir), ["build"]), /invalid toolchain version/);
  writeFileSync(join(dir, "project/package.json"), "{");
  assert.throws(() => chooseToolchain(host(dir), ["build"]), /package\.json: /);
});

test("a copy in <data>/bin runs the pin, else the default", t => {
  const { dir, write, json } = setup(t);
  write("data/bin/lith", "copy");
  for (const v of ["1.0.0", "2.0.0"]) write(`data/toolchains/${v}/bin/lith`, v);
  mkdirSync(join(dir, "project/src"), { recursive: true });
  const copy = over => host(dir, { exe: "data/bin/lith", own: undefined, ...over });
  assert.throws(() => chooseToolchain(copy(), ["build"]), /no default toolchain/);
  json("data/config.json", { defaultToolchain: "1.0.0" });
  assert.equal(chooseToolchain(copy(), ["toolchain", "list"]).version, "1.0.0");
  json("project/package.json", { lith: { toolchain: "2.0.0" } });
  assert.equal(chooseToolchain(copy(), ["build"]).version, "2.0.0");
  assert.deepEqual(chooseToolchain(copy({ env: { LITH_HOME: join(dir, "named") } }), ["build"]),
    { exe: join(dir, "named/bin/lith"), home: join(dir, "named"), version: "" });
});

test("the built lith runs the pinned version with its arguments and gives its exit code", { skip: process.platform === "win32" }, t => {
  const { dir, write, json } = setup(t);
  write("data/toolchains/9.9.9/bin/lith", '#!/bin/sh\necho "$LITH_TOOLCHAIN $LITH_HOME $*"\nexit 7\n');
  chmodSync(join(dir, "data/toolchains/9.9.9/bin/lith"), 0o755);
  json("project/package.json", { lith: { toolchain: "9.9.9" } });
  const env = { ...process.env, LITH_DATA_DIR: join(dir, "data"), LITH_HOME: undefined, LITH_TOOLCHAIN: undefined };
  const run = exe => spawnSync(exe, ["build", "a b", "--", "c"], { cwd: join(dir, "project"), env, encoding: "utf8" });
  const expected = `9.9.9 ${join(dir, "data/toolchains/9.9.9")} build a b -- c\n`;
  const direct = run(nativeLith());
  assert.deepEqual([direct.status, direct.stdout], [7, expected], direct.stderr);
  // as `toolchain use` installs it: through a link
  mkdirSync(join(dir, "data/bin"), { recursive: true });
  symlinkSync(nativeLith(), join(dir, "data/bin/lith"));
  const linked = run(join(dir, "data/bin/lith"));
  assert.deepEqual([linked.status, linked.stdout], [7, expected], linked.stderr);
  // and as a copy, which has no toolchain of its own
  write("data/config.json", '{"defaultToolchain":"9.9.9"}');
  json("project/package.json", { name: "unpinned" });
  copyFileSync(nativeLith(), join(dir, "data/bin/copy"));
  chmodSync(join(dir, "data/bin/copy"), 0o755);
  const copy = run(join(dir, "data/bin/copy"));
  assert.deepEqual([copy.status, copy.stdout], [7, expected], copy.stderr);
});
