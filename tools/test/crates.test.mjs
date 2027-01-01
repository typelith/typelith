// tools/build/crates.mjs: what goes into the crates for crates.io. A user's use of them is the suite product/crates (tools/ci/crates-try.mjs).
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { contents, CRATES, pack, resolveFeatures, stage } from "../build/crates.mjs";
import { licenseOf } from "../lib/licensing.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

test("features and targets go from crate to crate as in Cargo", () => {
  const crate = (name, features, ...dependencies) => [name, { name, features, dependencies: dependencies.map(d => ({ kind: null, target: null, optional: false, uses_default_features: false, features: [], req: "^1", ...d })) }];
  const ours = (name, more) => ({ name, path: "/" + name, ...more });
  const all = new Map([
    crate("lith-prebuild", { lapis: ["dep:ui"] }, ours("core", { features: ["net"] }), ours("ui", { optional: true }), ours("bus", { target: 'cfg(target_os = "linux")' })),
    crate("core", { net: ["dep:tls", "io?/net"], default: [] }, { name: "tls", optional: true }, { name: "io", optional: true }, { name: "log" }),
    crate("ui", { default: ["gpu"], gpu: ["dep:ash"] }, { name: "ash", optional: true }, { name: "log", features: ["std"] }, { name: "test-only", kind: "dev" }),
    crate("bus", { default: ["fd"], fd: [] }, { name: "log", uses_default_features: true }),
  ]);
  all.get("lith-prebuild").dependencies[1].uses_default_features = all.get("lith-prebuild").dependencies[2].uses_default_features = true;
  const said = features => {
    const { crates, on, external } = resolveFeatures(all, features);
    return { crates: [...crates].map(([name, c]) => name + " " + c.text).sort(), fd: on.get("bus").get("fd").text, external: [...external].flatMap(([table, rows]) => [...rows].map(([name, r]) => `${table} ${name} ${[...r.features]}`)).sort() };
  };
  const linux = 'target_os = "linux"';
  assert.deepEqual(said([]), { crates: [`bus ${linux}`, "core all()", "lith-prebuild all()"], fd: linux, external: ["| log ", "| tls ", `|${linux} log `] });
  assert.deepEqual(said(["lapis"]), { crates: [`bus ${linux}`, "core all()", "lith-prebuild all()", "ui all()"], fd: linux, external: ["| ash ", "| log std", "| tls ", `|${linux} log `] });
});

test("the crate is the whole runtime, with the ABI of this checkout", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-stage-"));
  stage(dir.path, "1.2.3");
  const read = path => readFileSync(join(dir.path, path), "utf8");
  for (const name of ["types.rs", "abi.gen.rs", "entries.rs"]) assert.equal(read("typelith/crates/lith-abi/src/" + name), readFileSync(join(ROOT, "crates/lith-abi/src", name), "utf8"));
  const [license, ...others] = ["lith", "lith-macros", "lith-core", "lith-abi", "lith-runtime", "lith-io", "lapis", "lapis-host"].map(name => licenseOf(ROOT, "crates/" + name));
  for (const other of others) assert.equal(other.id, license.id);
  for (const crate of CRATES) {
    const manifest = read(crate + "/Cargo.toml");
    assert.match(manifest, /^version = "1\.2\.3"$/m);
    assert.ok(manifest.split("\n").includes(`license = "${license.id}"`), crate);
    assert.equal(read(crate + "/LICENSE"), license.text.toString("utf8"), crate);
    assert.ok(read(crate + "/README.md").length > 0);
  }
  const manifest = read("typelith/Cargo.toml"), root = read("typelith/crates/lith/src/lib.rs");
  assert.match(manifest, /^lith-macros = \{ package = "typelith-macros", version = "=1\.2\.3"/m);
  // A dependency on a crate of this repository would be one that crates.io does not have
  assert.doesNotMatch(manifest, /^(?:lith|lapis)-(?!macros)[a-z-]* = /m);
  for (const name of ["lith_abi", "lith_core", "lith_runtime", "lith_io", "lith_db_sqlite", "lith_quickjs"]) assert.match(root, new RegExp(`\\n(?!#\\[cfg)[^\\n]*\\n(?:#\\[[^\\n]*\\n)*pub mod ${name};`), name);
  for (const name of ["lapis", "lapis_host", "lapis_gpu", "lith_presentation"]) assert.match(root, new RegExp(`#\\[cfg\\([^\\n]*feature = "lapis"[^\\n]*\\)\\]\\n(?:#\\[[^\\n]*\\n)*pub mod ${name};`), name);
  const lapis = JSON.parse(manifest.match(/^lapis = (\[[^\]]*\])/m)[1]);
  for (const name of ["taffy", "accesskit", "x11rb"]) assert.ok(lapis.includes("dep:" + name) && new RegExp(`^${name} = .*optional = true`, "m").test(manifest), name);
  for (const file of ["liblith.toml", "rust-toolchain.toml", "out/quickjs/quickjs.c"]) assert.ok(read("typelith/" + file).length > 0, file);
});

test("the same sources give the same crates", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "crates-pack-"));
  const [first, again] = ["first", "again"].map(name => pack("0.0.1", join(dir.path, name)).map(({ file }) => [file, contents(join(dir.path, name, file))]));
  assert.deepEqual(first.map(([file]) => file), CRATES.map(name => name + "-0.0.1.crate"));
  // Not the times and the place decide, but the content
  assert.deepEqual(first, again);
});
