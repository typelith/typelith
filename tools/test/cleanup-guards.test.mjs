import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { checkCleanup } from "../gates/cleanup.mjs";

const root = resolve(import.meta.dirname, "../..");
const tree = checkCleanup(root);
function plant(files, modules = []) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cleanup-"));
  for (const [file, body] of Object.entries(files)) {
    const path = join(dir.path, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
  return checkCleanup(dir.path, Object.keys(files), modules);
}

for (const name of ["layer-deps", "no-string-errno", "rust-sync", "config-and-env-sync"]) {
  test(name + " on tracked sources", () => assert.deepEqual(tree[name], []));
}

test("layer-deps resolves imports and checks Rust boundaries", () => {
  const files = {
    "packages/compiler/src/hir/x.ts": 'export * from "../fe/foo.ts";',
    "packages/compiler/src/mir/sub/x.ts": 'import type { X } from "../../fe/assemble/x.ts";',
    "packages/compiler/src/mir/analysis/escape-report.ts": 'import { OBJECT_REST_LANG, x } from "../../fe/assemble/stdlib.ts";',
    "packages/compiler/src/emit/x.ts": 'import("../fe/assemble.ts")',
    "crates/lith-core/src/winrt/x.rs": "use crate::{foo, jni::Thing};",
    "crates/lapis-gpu/Cargo.toml": '[dependencies]\nhost = { package = "lapis-host", path = "../lapis-host" }',
  };
  const issues = plant({ ...files,
    "packages/compiler/src/driver/cli.ts": 'import "../bindgen/index.ts";',
    "packages/compiler/src/mir/y.ts": 'import "../fe/spec/a.ts";',
  })["layer-deps"];
  assert.deepEqual(issues, Object.keys(files));
});

test("errno and capability queues, excluding type references and compiler queues", () => {
  const queue = "class Q implements AsyncIterableIterator<T> { next(){ return this.items.shift() } }";
  assert.deepEqual(plant({
    "packages/std/src/a.ts": 'e.message.startsWith("ENOENT")',
    "packages/compiler/src/b.ts": "message.startsWith('E')",
    "packages/camera/src/host/x.ts": queue,
    "packages/camera/src/host/y.ts": "const feed = { [Symbol.asyncIterator]() { return {next: () => q.shift()} } }",
    "packages/compiler/src/c.ts": queue,
    "packages/camera/src/y.ts": "type X = AsyncIterableIterator<T>",
    "packages/camera/src/z.ts": '// message.startsWith("E")',
  })["no-string-errno"], ["packages/std/src/a.ts", "packages/compiler/src/b.ts", "packages/camera/src/host/x.ts", "packages/camera/src/host/y.ts"]);
});

test("rust-sync checks grouped imports, aliases and poison recovery in production only", () => {
  const bad = ["use std::sync::Mutex as Lock;", "use std::{io, sync::{Arc,\n RwLock}};",
    "use std::sync::{Condvar};", "fn f() { x.unwrap_or_else(PoisonError::into_inner); }"];
  const files = Object.fromEntries(bad.map((body, i) => [`crates/a/src/${i}.rs`, body]));
  assert.deepEqual(plant({ ...files,
    "crates/a/src/lib.rs": "use parking_lot::Mutex;\n#[cfg(test)]\nmod fixture;\n#[cfg(test)]\nmod tests { use std::sync::Mutex; }",
    "crates/a/src/fixture.rs": bad[0], "crates/a/tests/x.rs": bad[0],
    "crates/a/src/y.rs": 'use std::{sync::Arc, io}; use tokio::sync::Mutex; // PoisonError',
  })["rust-sync"], Object.keys(files));
});

test("config-and-env-sync checks both warning spellings and public shim membership", () => {
  const files = Object.fromEntries(["als", "unmapped", "fs"].map(n => [`packages/host-node/src/lith/${n}.mjs`, ""]));
  for (const missing of ["warn", "warning", "ignore"]) {
    const pkg = JSON.stringify({ lith: { locales: ["en"], i18n: { missing } } });
    assert.deepEqual(plant({ ...files, "package.json": pkg }, ["fs"])["config-and-env-sync"].length, Number(missing === "ignore"));
  }
  for (const lith of [{ macros: { "@typelith/i18n": { missing: "bad" } } }, { locales: [] }, { macro: {} }, { typo: true }])
    assert.equal(plant({ "package.json": JSON.stringify({ lith }) })["config-and-env-sync"].length, 1);
  for (const modules of [[], ["fs", "extra"], ["fs", "als"]])
    assert.equal(plant(files, modules)["config-and-env-sync"].length, 1);
});
