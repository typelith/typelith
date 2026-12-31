// tools/gates/scope.mjs and inputs.mjs: which suites and test files a changed file reaches. Each case is a way that has to be
// found, or one that must not be there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { resolvesAlike } from "../gates/base.mjs";
import { changedFiles, mergeBase } from "../gates/change.mjs";
import { laterThan, inputsOf, linksUnbuilt, REPO_ROOT, select as selected, unfollowed, unread } from "../gates/scope.mjs";

const src = "packages/compiler/src/", test = name => `packages/compiler/test/${name}.test.mjs`;
/** What a change runs besides the tests of the selection, which every change runs. */
function select(changed, options) {
  const found = selected(changed, options);
  found.suites.delete("tools/selection");
  for (const name of ["scope", "base"]) found.files.delete(`tools/test/gates-${name}.test.mjs`);
  return found;
}
/** Whether a change of `path` runs `what`, a suite or a test file. */
const runs = (path, what, options) => { const { suites, files } = select([path], options); return what.endsWith(".mjs") ? files.has(what) : suites.has(what); };
const does = (path, ...all) => { for (const what of all) assert.equal(runs(path, what), true, `${path} → ${what}`); };
const doesNot = (path, ...all) => { for (const what of all) assert.equal(runs(path, what), false, `${path} → ${what}`); };

describe("what a changed file reaches", () => {
  it("a test file runs itself and the tests that import it", () => {
    const own = test("fe-t6-super-twice"), { suites, files, crates } = select([own]);
    assert.deepEqual([[...suites], [...files], crates.size], [["compiler/fe"], [own], 0]);
    does("packages/lapis/test/ui/text-input-filters.test.mjs", "packages/lapis/test/signals/lpf-source.test.mjs");
  });

  it("documents and files that nobody reads run nothing", () => {
    for (const path of ["docs/architecture/testing.md", "AGENTS.md", ".gitignore", ".github/ISSUE_TEMPLATE/bug.md"]) assert.deepEqual([...select([path]).suites], [], path);
  });

  it("what every program is made of runs what builds programs, and no Lean proof", () => {
    for (const path of ["packages/std/src/text/hex.ts", "crates/lith-core/src/kernel/io.rs", "crates/lith-io/src/lib.rs", src + "driver/cli.ts", "crates/lith-checker/src/lib.rs"]) {
      does(path, "compiler/corpus-dev", "std/wpt-dev", "compiler/inspector", test("driver-shards"), "packages/db/test/e2e-sqlite.test.mjs", "packages/lapis/test/host/native-primitives.test.mjs");
      doesNot(path, "lean/proofs", test("driver-coff"));
    }
  });

  it("a command of lith that no build goes through runs its tests, not every program", () => {
    doesNot(src + "driver/commands/templates.json", "compiler/corpus-dev", "packages/db/test/e2e-sqlite.test.mjs");
    doesNot(src + "host/commands/npm.ts", "compiler/corpus-dev");
    does(src + "driver/commands/templates.json", "product/crates");
  });

  it("a crate of one native module runs the programs that import it", () => {
    does("crates/lith-image/src/resize.rs", "packages/image/test/native.test.mjs", "rust/members");
    doesNot("crates/lith-image/src/resize.rs", "packages/db/test/e2e-sqlite.test.mjs", "compiler/corpus-dev");
    does("crates/lith-db-sqlite/src/lib.rs", "packages/db/test/e2e-sqlite.test.mjs");
    does("crates/lith-http23/base/src/exchange.rs", "packages/http/test/native.test.mjs");
    does("crates/lapis-path/src/lib.rs", "packages/lapis-editor/test/counters/ime.test.mjs"); // it names the directory of lapis-edit, for cargo
    does("crates/lapis-host/src/lib.rs", "packages/lapis/test/host/native-primitives.test.mjs");
    for (const [path, crate] of [["crates/lith-http23/base/src/exchange.rs", "lith-http23-base"], ["crates/lith-abi/src/lib.rs", "lith-core"], ["crates/lith-dbus/tests/support/mod.rs", "lapis-host"]]) assert.equal(select([path]).crates.has(crate), true, `${path} → ${crate}`);
  });

  it("a file outside the crates that one includes runs its cargo tests", () => {
    for (const [path, crate] of [["packages/std/src/intl/text.ts", "lith-intl"], ["packages/lapis/test/fixtures/mask-cases.tsv", "lapis-edit"], ["packages/lapis/test/fixtures/gesture-cases.json", "lapis"], ["packages/bindgen-runtime/src/bincode-le.ts", "lith-bindgen-conformance"],
      ["packages/compiler/src/driver/toolchain/layout-hash.gen.ts", "lith-abi"]]) assert.equal(select([path]).crates.has(crate), true, `${path} → ${crate}`);
  });

  it("Lean runs for what its scripts load and name", () => {
    for (const path of ["formal/LithFormal/AbiSpec.lean", src + "mir/verification/verify.ts", src + "emit/functions/m5-type-check.ts", src + "driver/hot-reload/hot-admit.gen.ts", "crates/lith-abi/src/abi.gen.rs", "crates/lith-runtime/src/gc/solver.rs"]) does(path, "lean/proofs");
    for (const path of [src + "driver/packaging/licenses.ts", "Cargo.toml", "crates/lith-dbus/tests/support/mod.rs", ".github/workflows/main.yml", "tools/gates/scope.mjs", "crates/lith-io/src/lib.rs"]) doesNot(path, "lean/proofs");
    does("tools/corpus/fe-worker.mjs", "lean/types");
  });

  it("a package runs the tests that load, compile, copy or name it, wherever they are", () => {
    does("packages/lapis-primitives/src/components/toggles.tsx", "packages/lapis/test/ui/components-controls.test.mjs", "packages/lapis/test/host/native-primitives.test.mjs");
    does("packages/db/src/index.ts", test("e2e-app-lapis"));
    does("packages/contacts/src/host/full/macos.ts", "packages/bindgen-darwin/test/hosts.test.mjs");
    does("packages/camera/src/index.ts", "packages/biometrics/test/contracts.test.mjs");
    doesNot("packages/db/src/index.ts", test("driver-watch-e2e"), "lean/proofs", "rust/default");
    doesNot("packages/clipboard/src/index.ts", "compiler/corpus-dev", "compiler/cache-verify");
  });

  it("data of tests runs the tests that read it", () => {
    does("tools/lapis/ir-audit-baseline.json", "lapis/ir-audit"); // an argument of its row
    does("packages/lapis-kit/recipes.json", "lapis/ir-audit"); // a macro reads it
    does("tests/trace/own/this-probes.ts", "compiler/corpus-dev", test("corpus-reference"));
    doesNot("tests/trace/own/this-probes.ts", "tools/test/gates-shard.test.mjs", "packages/db/test/e2e-sqlite.test.mjs");
    does("crates/lith-barcode/tests/fixtures/chinese.txt", "packages/lapis-kit/test/qr.test.mjs");
    does("examples/lapis-motion/app.tsx", test("driver-shards"));
    does("tests/spine/10-lapis-tsx/jsx-elements-and-styles.spine.md", "compiler/ir-spine");
  });

  it("a manifest counts for who resolves an import only when it says something else to them", () => {
    does("packages/db/package.json", "packages/db/test/e2e-sqlite.test.mjs", "product/npm-packages");
    for (const path of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"]) assert.match(select([path]).all, /decides what every module resolves to/);
  });

  it("what a shared file only lists is no input of all that read it", () => {
    doesNot("packages/lapis/src/styling/color.ts", "packages/db/test/e2e-sqlite.test.mjs");
    doesNot(src + "fe/diag.ts", "rust/clippy", "rust/checker");
    doesNot("packages/std/src/text/hex.ts", "rust/checker");
    for (const path of ["crates/lith-checker/src/config.rs", "tsrs/typelith.patch"]) does(path, "rust/checker");
    doesNot("packages/lapis-kit/src/tabs.tsx", "packages/compiler/test/gate-boundaries.test.mjs");
    doesNot("packages/clipboard/src/index.ts", "tools/test/ci-plan.test.mjs", "tools/test/gates-base.test.mjs");
    doesNot("crates/lith-db-sqlite/src/lib.rs", "packages/compiler/test/driver-target.test.mjs");
    does("packages/http/README.md", "product/npm-packages");
    doesNot("packages/http/README.md", "packages/compiler/test/driver-multi-entry.test.mjs");
    does("packages/tsconfig/tsconfig.json", "packages/db/test/e2e-sqlite.test.mjs");
  });

  it("an import that only names types loads its module, unless it is `import type`", () => {
    does(src + "fe/macro-worker.ts", test("driver-hot-channel")); // `import { type X } from` becomes `import {} from`
    does("packages/location/lith-native.json", test("driver-app-manifest")); // `import("../../" + name + "/lith-native.json")`
  });

  it("a constant of a module that is loaded late, and the paths of a shell script, are followed", () => {
    does("packages/compiler/test/fixtures/checker/hello.ts", test("emit-type-check")); // `const { FIXTURES } = await import("./x")`
    does("tools/platform-env/linux-bindgen.mjs", test("bindgen-dbus-packages")); // `node "$pkg/../../tools/…"`
  });

  it("what a program finds beside it runs its test", () => {
    does("examples/lapis-motion/lith.theme.ts", test("driver-shards")); // its package.json names it
    does("tests/lapis-probe/tsconfig.trace.json", test("e2e-lapis-hot")); // the program is made in a directory next to it
    does("packages/lapis/licenses/lucide.txt", test("e2e-app-lapis"));
    does("tsconfig.subset.json", test("e2e-algorithm-prune")); // the standard library extends it
  });

  it("a file that is removed runs what read it", () => {
    // each of them is one of a listed directory, or of a list that is made by going through directories
    does("crates/lith-io/src/gone.rs", "rust/default", "compiler/corpus-dev", "build/runtime");
    does(src + "driver/watch/gone.ts", "build/lith", "compiler/corpus-dev");
    does("tests/trace/own/gone.ts", "compiler/corpus-dev");
    assert.equal(select(["packages/lapis/test/fixtures/gone.json"]).files.size > 0, true);
    assert.deepEqual([...select([test("gone")]).files], []);
    does("tools/corpus/package.json", "compiler/corpus-dev"); // it said of what kind the modules below it are
  });

  it("the Android bindings are compared when one, its script, its class or the generator changes", () => {
    const speech = "packages/speech/";
    for (const path of [speech + "src/gen/android.gen.ts", speech + "bindgen/android/gen.sh", speech + "lith-native.json", "crates/lapis-host/android/lith/lapis/LapisSpeech.java",
      "packages/bindgen-android/bindgen/gen-module.sh", src + "bindgen/jvm/jvm-lower.ts"]) does(path, test("bindgen-android-packages"));
    doesNot(src + "bindgen/jvm/jvm-lower.ts", "compiler/corpus-dev", "rust/default");
  });

  it("a source of a command runs what starts the command, with what it imports of another; what the host of every lith loads, everything", () => {
    does(src + "bindgen/jvm/jvm-class.ts", test("driver-apk"), test("bindgen-dbus-packages")); // the packaging for Android reads archives with it
    for (const file of ["bindgen/jvm/jvm-class.ts", "bindgen/dbus/dbus-lower.ts", "driver/packaging/apk.ts", "driver/watch/loop.ts", "driver/hot-reload/hot-channel.ts", "host/commands/suite.ts"]) {
      assert.ok(existsSync(join(inputsOf().root, src + file)), file);
      doesNot(src + file, "compiler/corpus-dev");
    }
    does(src + "driver/watch/loop.ts", test("driver-watch-stop"), "compiler/inspector");
    does(src + "host/commands/suite.ts", "packages/std/test/unfinished-tests.test.mjs", test("driver-lith-config")); // `reject(project, "b", "test", entry)`
    does(src + "host/commands/suite.ts", "packages/host-node/test/commands-cli.test.mjs"); // `runCommand(host, "test", …)`
    does(src + "host/commands/npm.ts", "packages/host-node/test/commands-cli.test.mjs"); // `lith init` asks npm
    does(src + "driver/inspector/endpoint.ts", "compiler/corpus-dev"); // host-native/src/inspector-worker.ts
    does(src + "driver/build.ts", "compiler/corpus-dev", test("driver-apk"));
  });

  it("what is published runs the packing, and its programs", () => {
    for (const path of ["packages/loro/src/store/writer.ts", "packages/i18n/compiler/cli.mjs", "packages/image/package.json"]) does(path, "product/npm-packages", "tools/test/npm-pack.test.mjs");
    doesNot("packages/app/src/dialog.ts", "product/npm-packages"); // private
    does("packages/app/src/dialog.ts", "packages/lapis-compiler/test/packed-contracts.test.mjs");
    does("crates/lith-http23/base/src/exchange.rs", "product/npm-packages"); // its readme has a program
    doesNot("crates/lith-http23/base/src/exchange.rs", "tools/test/npm-pack.test.mjs");
  });

  it("what a build reads beside the sources runs the tests of the program", () => {
    does("packages/i18n/test/fixtures/basic/src/locales/ru.po", "packages/i18n/test/order.test.mjs", "packages/i18n/test/trans.test.mjs");
    does("packages/window/src/host/web.ts", "packages/lapis-capability-types/test/conditions.test.mjs");
    does("crates/lith-runtime/allocator/lithalloc.h", "packages/llvm/test/hello-link.test.mjs");
    does("crates/lapis/src/wire_sab.gen.rs", "packages/lapis/test/motion/ui-wire.test.mjs");
    does("packages/loro/test/core.ts", "packages/loro/test/core.test.mjs", "packages/loro/test/native.test.mjs");
    does("packages/i18n/compiler/edits.ts", "packages/web/test/cases.test.mjs"); // a program in a string imports it
  });

  it("a manifest runs the test that compares the graph with Cargo", () => does("crates/lith-dbus/Cargo.toml", "tools/test/gates-crates.test.mjs"));

  it("every change runs the tests that read the whole repository", () => {
    for (const path of ["docs/README.md", "packages/app/src/dialog.ts", "crates/lith-io/src/lib.rs"]) {
      const { suites, files } = selected([path]);
      assert.deepEqual([suites.has("tools/selection"), files.has("tools/test/gates-scope.test.mjs"), files.has("tools/test/gates-base.test.mjs")], [true, true, true], path);
    }
  });

  it("the scripts and descriptions of the D-Bus bindings run the test that finds them by a pattern", () => {
    for (const path of ["packages/keychain/bindgen/linux/gen.sh", "packages/clipboard/src/gen/new.dbus.gen.ts"]) does(path, test("bindgen-dbus-packages"));
  });

  it("an empty change is nothing to choose by", () => assert.match(select([]).all, /nothing is changed/));
});

describe("how suites are started", () => {
  const kinds = path => { const { suites, all, why } = select([path]); assert.equal(all, undefined); return [...suites].filter(id => /, which starts every suite$/.test(why.get(id) ?? [...why].find(([unit, reason]) => unit.includes("/") && /starts every/.test(reason))?.[1] ?? "")); };
  it("a change of the scheduler or the plan runs its tests and one suite of each kind", () => {
    for (const path of ["tools/gates.mjs", "tools/gates/scope.mjs", "tools/ci/plan.mjs", "tools/gates/admission.mjs"]) {
      const { suites, all } = select([path]);
      assert.equal(all, undefined, path);
      assert.ok(suites.size > 2 && suites.size < 16, `${path}: ${[...suites].join(" ")}`);
      assert.equal(suites.has("lean/proofs"), false, path);
    }
    does("tools/ci/plan.mjs", "tools/test/ci-plan.test.mjs");
  });
  it("the workflow of a pull request runs one suite for each thing that a machine gets", () => {
    const { suites } = select([".github/workflows/pr.yml"]);
    assert.ok([...suites].some(id => id.startsWith("lean/")) && [...suites].some(id => id.startsWith("rust/")) && suites.size < 14, [...suites].join(" "));
    assert.ok(kinds(".github/workflows/pr.yml").length > 0);
    // what an action runs to set a machine up, too
    assert.ok([...select(["tools/build/llvm-release.mjs"]).suites].some(id => id.startsWith("compiler/") || id.startsWith("lapis/")));
    assert.match(select(["mise.toml"]).all, /which Node/);
  });
  it("a workflow of main or daily runs what reads it, and no more", () => {
    for (const path of [".github/workflows/daily.yml", ".github/workflows/main.yml"]) assert.ok(select([path]).suites.size <= 1, path);
  });
  it("a static check runs no suite but its tests", () => {
    for (const path of ["tools/gates/boundaries.mjs", "tools/gates/docs-files.mjs", "tools/gates/dbus-descriptions.mjs"]) {
      const { suites } = select([path]);
      assert.deepEqual([...suites].filter(id => !["tools/node", "compiler/backend"].includes(id)), [], path);
    }
  });
});

describe("the graph", () => {
  it("every tracked file is read by a suite, or named as read by none", () => assert.deepEqual(unread(), []));

  it("a test that links programs is in a suite that needs the runtime", () => {
    assert.deepEqual(linksUnbuilt(), []);
    const suite = { id: "a/b", needs: [] }, file = test("e2e-dev");
    assert.deepEqual(linksUnbuilt(REPO_ROOT, [{ suite, file, starts: ["run:" + file] }]), [{ suite: "a/b", file }]);
  });

  it("follows every path that leads into too much, or a suite says what is meant", () => {
    assert.deepEqual(unfollowed(), []);
  });
});

/** A repository with one commit of `files`, on branch main. */
function repository(dir, files) {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const write = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  git("init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) write(path, text);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "base");
  return { git, write };
}

describe("the change", () => {
  it("is what differs from the merge base: committed, not committed and untracked", () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "gates-scope-"));
    const { git, write } = repository(dir.path, { "docs/a.md": "1", "crates/x/lib.rs": "1" });
    git("checkout", "-q", "-b", "lane");
    write("crates/x/lib.rs", "2");
    write("新.ts", "");
    git("add", "-A");
    git("commit", "-q", "-m", "lane");
    git("checkout", "-q", "main");
    write("docs/later.md", "x");
    git("add", "-A");
    git("commit", "-q", "-m", "main moves on");
    git("checkout", "-q", "lane");
    write("docs/a.md", "2");
    write("tools/new.mjs", "");
    assert.deepEqual(changedFiles(dir.path, "main").files, ["crates/x/lib.rs", "docs/a.md", "tools/new.mjs", "新.ts"]);
    assert.throws(() => changedFiles(dir.path, "no-such-ref"), /merge-base/);
  });

  it("starts at origin/main, else at main, and a named base is taken as it is", () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "gates-trunk-"));
    const { git } = repository(dir.path, {});
    git("checkout", "-q", "-b", "lane");
    git("branch", "-q", "-D", "main");
    assert.throws(() => mergeBase(dir.path), /no trunk ref found/);
    for (const ref of ["refs/heads/main", "refs/remotes/origin/main"]) {
      git("update-ref", ref, "HEAD");
      git("commit", "--allow-empty", "-qm", "on");
      assert.equal(mergeBase(dir.path), git("rev-parse", "HEAD^"), ref);
    }
    assert.equal(mergeBase(dir.path, "main"), git("rev-parse", "main"));
    git("update-ref", "refs/remotes/origin/main", git("commit-tree", "HEAD^{tree}", "-m", "unrelated"));
    assert.throws(() => mergeBase(dir.path), /merge-base/);
  });

  it("a manifest says the same when only its texts for people differ", () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "gates-manifest-"));
    const file = "packages/a/package.json", { git, write } = repository(dir.path, { [file]: '{"name":"a","version":"1","exports":"./a.ts"}' }), base = git("rev-parse", "HEAD");
    write(file, '{"name":"a","version":"2","description":"A","exports":"./a.ts"}');
    assert.equal(resolvesAlike(dir.path, base, file), true);
    write(file, '{"name":"a","version":"2","exports":"./b.ts"}');
    assert.equal(resolvesAlike(dir.path, base, file), false);
    assert.equal(resolvesAlike(dir.path, base, "packages/new/package.json"), false);
  });
});

it("a suite that reads the change and that only a later tier has is named", () => {
  const helper = select(["packages/bindgen-android/test-support/e2e.mjs"]), names = tier => laterThan(tier, helper).map(({ id }) => id);
  assert.deepEqual([names("mr"), names("daily")], [["packages/android"], []]);
  assert.deepEqual(laterThan("mr", select(["package.json"])), []);
});
