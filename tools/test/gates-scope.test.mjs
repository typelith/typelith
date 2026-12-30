// tools/gates/scope.mjs: path-based gate tiering and the set of changes.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

import { REPO_ROOT, analyzeImpact, changedFiles, mergeBase, frontendImportedByBackend, nodeFileInScope, scopeDecision, workspaceImpactGraph } from "../gates/scope.mjs";

describe("path-based gate tiering", () => {
  it("cargo: looks only at crates, Cargo manifests, cargo configuration and toolchain files", () => {
    assert.equal(scopeDecision("cargo", ["packages/compiler/src/mir/m3-licm.ts", "docs/x.md"]).run, false);
    for (const p of ["crates/lith/src/lib.rs", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", ".cargo/config.toml"]) {
      assert.equal(scopeDecision("cargo", ["docs/x.md", p]).run, true, p);
    }
  });

  it("cargo: files outside crates/ that a crate pulls in with include_str! / include_bytes! also trigger a run", () => {
    const crates = join(REPO_ROOT, "crates");
    const outside = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "target") walk(p);
        } else if (e.name.endsWith(".rs")) {
          for (const m of readFileSync(p, "utf8").matchAll(/\binclude_(?:str|bytes)!\(\s*"([^"]+)"\s*\)/g)) {
            const target = relative(REPO_ROOT, resolve(dirname(p), m[1])).split(sep).join("/");
            if (!target.startsWith("crates/")) outside.push(target);
          }
        }
      }
    };
    walk(crates);
    // There is one today (the collator_ascii test of lith-intl reads std's intl/text.ts); finding none means the scan itself is broken
    assert.ok(outside.includes("packages/std/src/intl/text.ts"), `inputs outside crates found: ${outside.join(", ")}`);
    for (const p of outside) assert.equal(scopeDecision("cargo", ["docs/x.md", p]).run, true, `${p} is referenced by crate sources but does not trigger the cargo gate`);
  });

  it("tests and corpus: skipped only when all changes are in docs and .md", () => {
    assert.equal(scopeDecision("tests", ["docs/driver.md", "docs/img/a.svg", "CLAUDE.md", "README.md"]).run, false);
    assert.equal(scopeDecision("tests", ["docs/driver.md", "tools/gates.mjs"]).run, true);
    assert.equal(scopeDecision("tests", ["tests/trace/a.ts"]).run, true);
  });

  it("release corpus: compiler after HIR, LLVM, hosts, std, crates, corpus and tools; front end and docs do not trigger", () => {
    for (const p of [
      "packages/compiler/src/mir/pipeline/release-pipeline.ts", "packages/compiler/src/mir/m3-gvn.ts", "packages/compiler/src/emit/functions/m5-codegen.ts",
      "packages/compiler/src/driver/pipeline.ts", "packages/compiler/src/hir/schema.ts", "packages/llvm/src/index.ts",
      "packages/host-node/src/cli-host.mjs", "packages/std/src/collections/array.ts", "crates/lith-runtime/src/lib.rs", "Cargo.lock",
      "packages/db/src/index.ts", "packages/lapis/src/index.ts", "packages/lapis-compiler/src/a.ts",
      "packages/i18n/src/a.ts", "tools/corpus-run.mjs", "tools/corpus/worker.mjs", "tests/trace/a.ts", "tests/pass-dev.txt", "pnpm-lock.yaml",
    ]) assert.equal(scopeDecision("release", ["docs/x.md", p]).run, true, p);
    assert.equal(scopeDecision("release", [
      "packages/compiler/src/fe/passes/t5/t5-calls.ts", "packages/compiler/src/fe/checker/emit.ts",
      "packages/compiler/test/fe-x.test.mjs", "docs/mir-release.md", "AGENTS.md",
    ]).run, false);
  });

  it("release corpus: front end modules in the transitive import closure of mir/ and emit/ also trigger when changed", () => {
    const imported = frontendImportedByBackend();
    // program.ts re-exports type-import.ts / types-canon.ts and decls.ts imports module-order.ts: a one-hop scan would miss them
    for (const f of ["classes", "program", "decls", "type-import", "types-canon", "module-order"]) {
      assert.ok(imported.has(`packages/compiler/src/fe/assemble/${f}.ts`), `front end modules found: ${[...imported].join(", ")}`);
    }
    for (const p of imported) assert.equal(scopeDecision("release", ["docs/x.md", p]).run, true, `${p} is imported by mir/ or emit/ but does not trigger the release corpus`);
    assert.equal(scopeDecision("release", ["docs/x.md", "packages/host-native/src/cli-host.ts"]).run, true);
    // Other front end files do not trigger
    assert.equal(scopeDecision("release", ["packages/compiler/src/fe/passes/t5/t5-calls.ts"]).run, false);
  });

  it("the checker of the native compiler is no part of the runtime", () => {
    for (const p of ["tsrs/typelith.patch", "crates/lith-checker/src/native.rs"]) {
      const { fullFallback, affectedCrates, affectedPackages, domains } = analyzeImpact([p]);
      assert.deepEqual([fullFallback, [...affectedCrates], domains.compiler.run], [false, [], true], p);
      for (const pkg of ["compiler", "host-native"]) assert.ok(affectedPackages.has(pkg), p);
    }
  });

  it("a changed test file affects itself alone, and a corpus program the tests that reach the corpus", () => {
    const test = "packages/compiler/test/fe-t6-super-twice.test.mjs", other = "packages/compiler/test/driver-licenses.test.mjs";
    const impact = analyzeImpact([test]);
    assert.deepEqual([impact.fullFallback, impact.affectedPackages.size, impact.toolsChanged], [false, 0, false]);
    for (const k of ["cargo", "compiler", "formal", "lapis", "release"]) assert.equal(impact.domains[k].run, false, k);
    assert.equal(impact.domains.tests.run, true);
    assert.deepEqual([test, other, "tools/test/gates-shard.test.mjs"].map(file => nodeFileInScope(file, "all", impact)), [true, false, false]);
    // with a source file beside it the package is affected as before
    assert.equal(nodeFileInScope(other, "all", analyzeImpact([test, "packages/compiler/src/mir/verification/verify.ts"])), true);

    const corpus = analyzeImpact(["tests/trace/own/this-probes.ts"]);
    assert.deepEqual([corpus.affectedPackages.size, corpus.domains.compiler.run], [0, true]);
    assert.equal(nodeFileInScope("packages/compiler/test/corpus-reference.test.mjs", "all", corpus), true);
    assert.equal(nodeFileInScope("tools/test/gates-shard.test.mjs", "all", corpus), false);
  });

  it("a changed test file also reaches the test that imports it", () => {
    const impact = analyzeImpact(["packages/lapis/test/ui/text-input-filters.test.mjs"]);
    assert.equal(nodeFileInScope("packages/lapis/test/signals/lpf-source.test.mjs", "all", impact), true);
    assert.equal(nodeFileInScope("packages/lapis/test/ui/text-input-filters.test.mjs", "all", impact), true);
  });

  it("empty set of changes: no tiering, run everything", () => {
    for (const k of ["cargo", "tests", "release"]) assert.equal(scopeDecision(k, []).run, true);
    assert.throws(() => scopeDecision("nope", ["a"]), /unknown gate kind/);
  });

  it("merge base prefers origin/main, falls back in order only when the ref is missing, and an explicit base does not fall back", (t) => {
    const repo = mkdtempSync(join(tmpdir(), "lith-trunk-"));
    t.after(() => rmSync(repo, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "lane");
    git("commit", "--allow-empty", "-qm", "root");
    assert.throws(() => mergeBase(repo), /no trunk ref found/);
    for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
      git("update-ref", ref, "HEAD");
      git("commit", "--allow-empty", "-qm", "advance");
      assert.equal(mergeBase(repo), git("rev-parse", "HEAD^"), ref);
    }
    assert.equal(mergeBase(repo, "main"), git("rev-parse", "main"));
    assert.throws(() => mergeBase(repo, "missing"), /git merge-base/);
    const unrelated = git("commit-tree", "HEAD^{tree}", "-m", "unrelated");
    git("update-ref", "refs/remotes/origin/main", unrelated);
    assert.throws(() => mergeBase(repo), /git merge-base refs\/remotes\/origin\/main/);
  });

  it("set of changes = merge base to working tree: committed, uncommitted and untracked all count; a missing base is an error", () => {
    const repo = mkdtempSync(join(tmpdir(), "lith-scope-"));
    const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    const write = (p, t) => { mkdirSync(dirname(join(repo, p)), { recursive: true }); writeFileSync(join(repo, p), t); };
    try {
      git("init", "-q", "-b", "main");
      write("docs/a.md", "1");
      write("crates/x/lib.rs", "1");
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      git("checkout", "-q", "-b", "lane");
      write("crates/x/lib.rs", "2");
      git("commit", "-q", "-am", "lane");
      git("checkout", "-q", "main");
      write("docs/later-on-main.md", "x");
      git("add", "-A");
      git("commit", "-q", "-m", "main moves");
      git("checkout", "-q", "lane");
      write("docs/a.md", "2"); // uncommitted
      write("tools/new.mjs", ""); // untracked
      const { files } = changedFiles(repo, "main");
      // Commits on main afterwards do not count (merge base); lane commits, uncommitted and untracked changes do
      assert.deepEqual(files, ["crates/x/lib.rs", "docs/a.md", "tools/new.mjs"]);
      assert.throws(() => changedFiles(repo, "no-such-ref"), /git merge-base/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("8 domains and the reverse dependency closure: changing one capability package or Lapis UI does not trigger compiler/formal; touching a root lock file upgrades to a full run", () => {
    for (const crate of ["lith-io", "lith-crypto", "lith-intl", "lith-runtime", "lith-abi", "lith-core"]) {
      const impact = analyzeImpact(["crates/" + crate + "/src/lib.rs"]);
      assert.ok(impact.affectedPackages.has("compiler") && impact.affectedPackages.has("std"), crate);
      assert.ok(impact.domains.compiler.run, crate);
    }
    assert.ok(analyzeImpact(["crates/lith-db/src/lib.rs"]).affectedPackages.has("db"));
    assert.ok(analyzeImpact(["crates/lapis-host/src/lib.rs"]).affectedPackages.has("lapis"));
    const capOnly = analyzeImpact(["packages/clipboard/src/index.ts"]);
    assert.equal(capOnly.fullFallback, false);
    assert.equal(capOnly.domains.compiler.run, false);
    assert.equal(capOnly.domains.formal.run, false);
    assert.equal(capOnly.domains["cache-verify"].run, false);

    const cacheTouch = analyzeImpact(["packages/compiler/src/driver/cache/keys.ts"]);
    assert.equal(cacheTouch.domains["cache-verify"].run, true);
    const cacheInputTouch = analyzeImpact(["packages/host-node/src/cache-inputs.mjs"]);
    assert.equal(cacheInputTouch.domains["cache-verify"].run, true);
    for (const path of ["packages/compiler/src/fe/plan.ts", "packages/compiler/src/fe/session.ts", "packages/compiler/src/fe/checker/tir/surface.ts"]) {
      assert.equal(analyzeImpact([path]).domains["cache-verify"].run, true, path);
    }
    const emitOnly = analyzeImpact(["packages/compiler/src/emit/ir/m5-mangle.ts"]);
    assert.equal(emitOnly.domains["cache-verify"].run, false);
    assert.ok(capOnly.affectedPackages.has("clipboard"));
    assert.ok(capOnly.affectedPackages.has("lapis-capability-types"), "clipboard contract test lives in lapis-capability-types/test");
    assert.equal(capOnly.affectedPackages.has("biometrics"), false, "1-hop testHostOf must not fan out to all capability packages");
    assert.equal(capOnly.affectedPackages.has("compiler"), false);

    const camOnly = analyzeImpact(["packages/camera/src/index.ts"]);
    assert.ok(camOnly.affectedPackages.has("camera"));
    assert.ok(camOnly.affectedPackages.has("biometrics"), "camera contract test lives in biometrics/test");
    for (const pkg of ["camera", "shortcut", "lapis"]) {
      assert.ok(analyzeImpact(["packages/" + pkg + "/src/index.ts"]).affectedPackages.has("lapis-capability-types"),
        pkg + ": the platform programs are type-checked by lapis-capability-types/test/programs.test.mjs");
    }

    const lapisUi = analyzeImpact(["packages/lapis-primitives/src/index.ts"]);
    assert.equal(lapisUi.domains.lapis.run, true);
    assert.equal(lapisUi.domains.compiler.run, false);
    assert.ok(lapisUi.affectedPackages.has("lapis-primitives"));
    assert.ok(lapisUi.affectedPackages.has("lapis-kit"));

    const lockTouch = analyzeImpact(["Cargo.lock"]);
    assert.equal(lockTouch.fullFallback, true);
    assert.ok(lockTouch.affectedPackages.has("compiler"));

    // capability crates map to their packages without fullFallback, and --lane lapis includes packages/db tests
    const loroCrate = analyzeImpact(["crates/lith-loro/src/lib.rs"]);
    assert.equal(loroCrate.fullFallback, false);
    assert.ok(loroCrate.affectedPackages.has("loro"));
    assert.equal(loroCrate.domains.lapis.run, true);

    const http23Crate = analyzeImpact(["crates/lith-http23/base/src/exchange.rs"]);
    assert.equal(http23Crate.fullFallback, false);
    assert.ok(http23Crate.affectedPackages.has("std") && http23Crate.affectedPackages.has("compiler"));
    assert.equal(http23Crate.domains.compiler.run, true);
    assert.equal(http23Crate.domains["std-wpt"].run, true);

    for (const [crate, pkg] of [["lith-dbus", "bindgen-dbus"], ["lith-jni", "bindgen-android"], ["lith-winrt", "bindgen-windows"], ["lith-swift", "bindgen-darwin"]]) {
      const imp = analyzeImpact([`crates/${crate}/src/lib.rs`]);
      assert.equal(imp.fullFallback, false, crate);
      assert.ok(imp.affectedPackages.has(pkg), `${crate} -> ${pkg}`);
    }
    assert.equal(nodeFileInScope("packages/db/test/sqlite.test.mjs", "lapis", undefined), true);
  });
});

it("a crate that is a member only because a member names it by path is in the crate graph", () => {
  const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 1 << 26 }));
  const members = metadata.packages.map(p => p.name).sort();
  assert.deepEqual([...workspaceImpactGraph().crateDirToName.values()].sort(), members);
  assert.ok(analyzeImpact(["crates/lith-http23/base/src/exchange.rs"]).affectedCrates.has("lith-http23-base"));
});

it("Lean runs for what it reads, also when everything else runs", () => {
  const runs = (...changed) => { const { domains, fullFallback } = analyzeImpact(changed); return [domains.formal.run, domains.types.run, fullFallback]; };
  const src = "packages/compiler/src/";
  for (const file of ["formal/LithFormal/AbiSpec.lean", ".github/workflows/pr.yml", ".github/actions/lean/action.yml"]) assert.deepEqual(runs(file).slice(0, 2), [true, true], file);
  // the certificates and the canaries run these
  for (const file of [src + "mir/verification/verify.ts", src + "emit/functions/m5-type-check.ts", src + "driver/hot-reload/hot-admit.gen.ts", "crates/lith-abi/src/types.rs", "crates/lith-runtime/src/gc/solver.rs", "tools/gates/lex-strip.mjs"]) assert.equal(runs(file)[0], true, file);
  for (const file of [src + "fe/checker/emit.ts", "crates/lith-checker/src/lib.rs", "tools/corpus/fe-worker.mjs", src + "hir/types/types.ts"]) assert.equal(runs(file)[1], true, file);
  for (const file of [src + "driver/packaging/licenses.ts", src + "driver/commands/project.ts", "crates/lith-io/src/lib.rs"]) assert.deepEqual(runs(file).slice(0, 2), [false, false], file);
  // everything else runs for these
  for (const file of [".github/actions/runtime-list/action.yml", "Cargo.toml", "crates/inspect-cfg.rs", "tools/gates/scope.mjs", "nobody-knows-this"]) assert.deepEqual(runs(file), [false, false, true], file);
  assert.deepEqual(runs(), [true, true, true]);
});

it("unrecognized paths: every gate kind runs but Lean; changing the script of a step runs that step", () => {
  for (const path of ["mise.toml", "share/x", ".gitignore"]) {
    const { domains } = analyzeImpact([path]);
    for (const [kind, d] of Object.entries(domains)) assert.equal(d.run, !["formal", "types"].includes(kind), `${path} ${kind}`);
    assert.match(domains.compiler.why, /run all/);
  }
  // A path that no longer exists would let its check be skipped, so each has to be in the tree.
  for (const [kind, path] of [["compiler", "tools/corpus/std-corpus.mjs"], ["compiler", "tools/bench.mjs"],
    ["lapis", "tools/lapis/lapis-ir-audit.mjs"], ["std-wpt", "tools/corpus/corpus-ext.mjs"], ["cache-verify", "tools/corpus-run.mjs"],
    ...["fe/checker/tir/surface", "fe/plan", "fe/session", "fe/session-graph", "fe/tir-round", "fe/spec/module-keys", "driver/frontend", "driver/workers/macro-worker-program",
      "driver/project/plugin-command", "driver/codegen/llvm-task"].map(name => ["cache-verify", `packages/compiler/src/${name}.ts`])]) {
    assert.ok(existsSync(new URL("../../" + path, import.meta.url)), path);
    assert.equal(scopeDecision(kind, [path]).run, true, `${kind} ${path}`);
  }
});

it("non-ASCII file names enter the set of changes unchanged", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "lith-scope-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "base");
  writeFileSync(join(repo, "新.ts"), "");
  git("add", "-A");
  writeFileSync(join(repo, "未跟踪.ts"), "");
  assert.deepEqual(changedFiles(repo, "main").files, ["新.ts", "未跟踪.ts"]);
});
