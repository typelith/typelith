import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { crossRootEscapes } from "../repo-boundary.mjs";
import { bannedCrates, checkCore } from "../boundaries.mjs";
import { CORE, PARTS } from "../parts.mjs";
import { toolTestFiles } from "../test-files.mjs";

function repo(files, links = {}) {
  const top = mkdtempSync(join(tmpdir(), "repo-boundary-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    writeFileSync(join(top, path), text);
  }
  for (const [from, to] of Object.entries(links)) symlinkSync(to, join(top, from));
  return top;
}

describe("cross-root escape gate", () => {
  it("accepts imports that stay inside the repository, including the relocated Lapis packages", () => {
    const top = repo({
      "lith/packages/lapis/a.ts": "export {};", "lith/packages/i18n/b.ts": "export {};",
      "lith/a/b.mjs": "import x from '../c.mjs'; import y from '../packages/lapis/a.ts'; export * from '../packages/i18n/b.ts';",
      "lith/a/c.mjs": "const m = await import('./b.mjs'); // import z from '../../../tools/x.mjs'\nexport {};",
      "lith/c.mjs": "export {};",
    });
    try { assert.deepEqual(crossRootEscapes(join(top, "lith")), []); } finally { rmSync(top, { recursive: true }); }
  });

  it("flags static, re-export, dynamic, require, new URL and Rust include escapes with file:line", () => {
    const top = repo({
      "tools/v1.mjs": "export {};", "packages/other/x.ts": "export {};",
      "lith/s.mjs": "import a from '../tools/v1.mjs';",
      "lith/r.mjs": "\nexport { b } from '../tools/v1.mjs';",
      "lith/d.mjs": "const m = await import('../tools/v1.mjs');",
      "lith/q.cjs": "const m = require('../tools/v1.mjs');",
      "lith/u.mjs": "new URL('../tools/v1.mjs', import.meta.url);",
      "lith/o.ts": "import o from '../packages/other/x.ts';",
      "lith/crates/k/src/lib.rs": 'const A: &str = include_str!("../../../../tools/v1.mjs");',
    });
    try {
      const hits = crossRootEscapes(join(top, "lith"));
      for (const file of ["s.mjs", "r.mjs", "d.mjs", "q.cjs", "u.mjs", "o.ts", "crates/k/src/lib.rs"])
        assert.ok(hits.some(h => h.startsWith(file + ":")), file + " in " + hits.join("\n"));
      assert.ok(hits.some(h => h.startsWith("r.mjs:2:")));
      assert.equal(hits.length, 7);
    } finally { rmSync(top, { recursive: true }); }
  });

  it("resolves symlinks: rejects both tools and the former root Lapis exception", () => {
    const top = repo({ "tools/v1.mjs": "export {};", "packages/lapis/a.ts": "export {};", "lith/x.mjs": "import a from './out/v1.mjs'; import b from './lap/a.ts';" });
    symlinkSync(join(top, "tools"), join(top, "lith/out"));
    symlinkSync(join(top, "packages/lapis"), join(top, "lith/lap"));
    try {
      const hits = crossRootEscapes(join(top, "lith"));
      assert.equal(hits.length, 2, hits.join("\n"));
      assert.match(hits[1], /^x\.mjs:1: \.\/lap\/a\.ts/);
      assert.match(hits[0], /^x\.mjs:1: \.\/out\/v1\.mjs/);
    } finally { rmSync(top, { recursive: true }); }
  });

  it("flags CARGO_MANIFEST_DIR leading slash, Rust raw strings, Cargo.toml path, TS triple-slash reference and template imports", () => {
    const top = repo({
      "outside/secret.txt": "x",
      "outside/crate/Cargo.toml": '[package]\nname = "ext"\nversion = "0.1.0"\n',
      "outside/types.d.ts": "declare const X: number;",
      "lith/crates/a/Cargo.toml": '[package]\nname = "a"\nversion = "0.1.0"\n[dependencies]\next = { path = "../../../outside/crate" }\n',
      "lith/crates/a/src/sub/mod.rs": [
        'const A: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../outside/secret.txt"));',
        'const B: &str = include_str!(r#"../../../../../outside/secret.txt"#);',
      ].join("\n"),
      "lith/packages/p/ref.ts": '/// <reference path="../../../outside/types.d.ts" />\nexport const y = 1;\n',
      "lith/packages/p/dyn.mjs": 'const k = "a"; await import(`../../../outside/${k}.mjs`); new URL(`../../../outside/${k}.txt`, import.meta.url);\n',
    });
    try {
      const hits = crossRootEscapes(join(top, "lith"));
      assert.ok(hits.some(h => h.startsWith("crates/a/Cargo.toml:5:")), hits.join("\n"));
      assert.ok(hits.some(h => h.startsWith("crates/a/src/sub/mod.rs:1:")), hits.join("\n"));
      assert.ok(hits.some(h => h.startsWith("crates/a/src/sub/mod.rs:2:")), hits.join("\n"));
      assert.ok(hits.some(h => h.startsWith("packages/p/ref.ts:1:")), hits.join("\n"));
      assert.equal(hits.filter(h => h.startsWith("packages/p/dyn.mjs:1:")).length, 2, hits.join("\n"));
    } finally { rmSync(top, { recursive: true }); }
  });
});

describe("banned crates", () => {
  it("are matched by exact package name in a manifest and in the lock file, never openssl-probe", () => {
    assert.deepEqual(bannedCrates("Cargo.lock", 'name = "native-tls"\nname = "openssl-sys"\nname = "openssl-probe"\nname = "rustls"\n'), ["native-tls", "openssl-sys"]);
    assert.deepEqual(bannedCrates("crates\/a\/Cargo.toml", '[dependencies]\nrustls = "1"\nnative_tls = "1"\n[dev-dependencies.openssl-sys]\nversion = "0.9"\n'), ["native_tls", "openssl-sys"]);
    assert.deepEqual(bannedCrates("crates\/a\/Cargo.toml", '[package]\nname = "ok"\n[dependencies]\nopenssl-probe = "1"\n'), []);
  });
});

describe("tool test discovery", () => {
  it("finds the tools/**/*.test.mjs suites", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const found = new Set(toolTestFiles(root).map(f => f.slice(root.length + 1)));
    for (const f of ["tools/darwin/frame-pacing.test.mjs", "tools/test/formal-budget-log.test.mjs",
      "tools/test/joblock.test.mjs", "tools/test/bench-watch.test.mjs", "tools/ext-select/selection.test.mjs"]) assert.ok(found.has(f), f);
  });
});

describe("the core of the compiler", () => {
  const src = "packages/compiler/src/", found = files => {
    const top = repo(Object.fromEntries(Object.entries(files).map(([path, text]) => [src + path, text])));
    try { return checkCore(top); } finally { rmSync(top, { recursive: true }); }
  };
  const part = { "driver/watch/watch.ts": "export const LIMIT = 5;\nexport interface Plan { a: number }\n" };

  it("imports nothing of a part, not even a constant and not by a detour", () => {
    assert.match(found({ ...part, "driver/build.ts": 'import { LIMIT } from "./watch/watch.ts";\n' })[0], /build\.ts imports .*watch\.ts, which only some commands need/);
    assert.match(found({ ...part, "driver/build.ts": 'import "../util/x.ts";\n', "util/x.ts": 'export { LIMIT } from "../driver/watch/watch.ts";\n' })[0], /\(driver\/build\.ts > util\/x\.ts > driver\/watch\/watch\.ts\)$/);
    assert.equal(found({ ...part, "driver/build.ts": 'import { type Plan, LIMIT } from "./watch/watch.ts";\n' }).length, 1);
    assert.equal(found({ ...part, "driver/build.ts": 'import * as watch from "./watch/watch.ts";\n' }).length, 1);
  });

  it("may name types of a part, and a part may import another", () => {
    assert.deepEqual(found({ ...part, "driver/build.ts": 'import type { Plan } from "./watch/watch.ts";\nimport { type Plan as P } from "./watch/watch.ts";\n' }), []);
    assert.deepEqual(found({ ...part, "driver/cli.ts": 'import { LIMIT } from "./watch/watch.ts";\nimport "./build.ts";\n', "driver/build.ts": "export {};\n" }), []);
  });

  it("and its parts are where the lists say", () => {
    for (const path of [...CORE, ...PARTS]) assert.ok(existsSync(join(resolve(import.meta.dirname, "../../.."), path)), path);
  });
});
