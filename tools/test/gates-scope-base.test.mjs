// What scope.mjs reads against the base commit: gone packages, the lock file and rows of the catalogue.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { changedImporters } from "../gates/base.mjs";
import { REPO_ROOT, TOOLS_APART, analyzeImpact, nodeFileInScope } from "../gates/scope.mjs";
import { compareBuilds, licensesOfShards } from "../gates/built.mjs";

const lock = ({ dep = "1.0.0", deep = "sha512-a", settings = "false", pnpm = "12.0.0" } = {}) => `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: ${pnpm}
        version: ${pnpm}

packages: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: ${settings}

importers:

  .: {}

  packages/direct:
    dependencies:
      outer:
        specifier: ^1
        version: 1.0.0

  packages/other:
    dependencies:
      alone:
        specifier: ^1
        version: ${dep}
      '@x/direct':
        specifier: workspace:*
        version: link:../direct

packages:

  alone@${dep}:
    resolution: {integrity: sha512-z}

  inner@2.0.0:
    resolution: {integrity: ${deep}}

  outer@1.0.0:
    resolution: {integrity: sha512-o}

snapshots:

  alone@${dep}: {}

  inner@2.0.0: {}

  outer@1.0.0:
    dependencies:
      inner: 2.0.0
`;

describe("the lock file as data", () => {
  it("names the importers whose resolution changed, also through what they depend on", () => {
    assert.deepEqual(changedImporters(lock(), lock()), []);
    assert.deepEqual(changedImporters(lock(), lock({ dep: "1.1.0" })), ["packages/other"]);
    assert.deepEqual(changedImporters(lock(), lock({ deep: "sha512-b" })), ["packages/direct"]);
  });

  it("cannot tell when a setting or the package manager changed", () => {
    assert.equal(changedImporters(lock(), lock({ settings: "true" })), undefined);
    assert.equal(changedImporters(lock(), lock({ pnpm: "12.1.0" })), undefined);
  });

  it("reads the lock file of this repository", () => {
    const text = readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    assert.deepEqual(changedImporters(text, text), []);
  });
});

/** A repository with the two commits `before` and `after`, each a map of path → content (null: removed). */
function withRepository(before, after, run) {
  const root = mkdtempSync(join(tmpdir(), "gates-scope-"));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const commit = files => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(root, path));
      else {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
      }
    }
    git("add", "-A");
    git("commit", "-qm", "c");
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    const base = commit(before);
    commit(after);
    run(root, base);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const catalogue = rows => `export const SUITES = [${rows.map(([id, pattern]) => `{ id: "${id}", step: "node-tests", files: /${pattern}/ }`).join(",")}];\n`;

describe("changes read against the base", () => {
  const before = {
    "packages/old/package.json": { name: "@x/old" },
    "packages/user/package.json": { name: "@x/user", dependencies: { "@x/old": "workspace:*" } },
    "packages/apart/package.json": { name: "@x/apart" },
    "tools/gates/catalogue.mjs": catalogue([["a/a", "a[.]test"], ["b/b", "b[.]test"]]),
    "tools/gates/test-times.json": {},
  };

  it("a package that is gone affects those that named it, and nothing else", () => {
    withRepository(before, { "packages/old/package.json": null }, (root, base) => {
      const impact = analyzeImpact(["packages/old/package.json"], root, base);
      assert.equal(impact.fullFallback, false);
      assert.equal(impact.affectedPackages.has("user"), true);
      assert.equal(impact.affectedPackages.has("apart"), false);
      assert.equal(analyzeImpact(["packages/old/package.json"], root).fullFallback, true);
      assert.equal(analyzeImpact(["packages/never/x.ts"], root, base).fullFallback, true);
    });
  });

  it("a row of the catalogue concerns its own suite, the recorded times no package", () => {
    const after = { "tools/gates/catalogue.mjs": catalogue([["a/a", "a[.]test"], ["b/b", "c[.]test"]]), "tools/gates/test-times.json": { x: 1 } };
    withRepository(before, after, (root, base) => {
      const impact = analyzeImpact(Object.keys(after), root, base);
      assert.equal(impact.fullFallback, false);
      assert.deepEqual(impact.changedSuites.map(suite => suite.id), ["b/b"]);
      assert.equal(impact.toolsChanged, true);
      assert.equal(impact.domains.tests.run, true);
      assert.equal(impact.affectedPackages.size, 0);
      assert.equal(nodeFileInScope("packages/apart/c.test.mjs", "all", impact), true);
      assert.equal(nodeFileInScope("packages/apart/d.test.mjs", "all", impact), false);
    });
  });
});


describe("rules that paths alone decide", () => {
  it("runs the inspect suites for a change of any crate", () => {
    assert.equal(analyzeImpact(["crates/lith-runtime/src/inspector/debugger.rs"]).domains.inspect.run, true);
  });

  it("runs everything for a tool that builds or tests use", () => {
    for (const path of ["tools/lib/native-lith.mjs", "tools/build/liblith-cas.mjs", "tools/platform-env/x.sh", "tools/bench.mjs"]) {
      assert.equal(analyzeImpact([path]).fullFallback, true, path);
    }
    assert.equal(analyzeImpact(["tools/ci/plan.mjs", "tools/test/ci-plan.test.mjs"]).fullFallback, false);
    // nothing outside the parts that stand apart imports them
    const files = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "-z", "packages/*.mjs", "packages/*.ts", "tools/*.mjs"], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\0")
      .filter(file => file && !TOOLS_APART.some(dir => file.startsWith(dir)));
    const users = files.filter(file => [...readFileSync(join(REPO_ROOT, file), "utf8").matchAll(/^\s*(?:import|export)\b[^"'\n]*["'](\.[^"']+)["']/gm)]
      .some(m => /\.(?:mjs|js|ts)$/.test(m[1]) && TOOLS_APART.some(dir => relative(REPO_ROOT, resolve(REPO_ROOT, dirname(file), m[1])).startsWith(dir))));
    assert.deepEqual(users, []);
  });

  it("selects every package for a change of what programs are built with", () => {
    for (const path of ["packages/std/src/text/hex.ts", "packages/compiler/src/fe/diag.ts", "packages/host-node/src/cache-root.mjs", "crates/lith-http23/src/h3.rs", "crates/lith-core/src/kernel/io.rs"]) {
      const impact = analyzeImpact([path]);
      for (const pkg of ["compiler", "std", "db", "http", "image", "web", "lapis"]) assert.equal(impact.affectedPackages.has(pkg), true, `${path} → ${pkg}`);
      assert.equal(impact.domains.lapis.run, true, path);
    }
    assert.equal(analyzeImpact(["packages/db/src/index.ts"]).affectedPackages.has("compiler"), false);
    assert.equal(analyzeImpact(["tests/ext/h2spec/server/main.ts"]).affectedPackages.has("db"), false);
  });
});

const licenses = (db, name = "x") => ({ texts: ["t"], packages: [{ name: "own", texts: [0] }, { name, texts: [0] }], sets: [[0], [0, 1]], shards: { core: [0], intl: [0], db } });
const build = (change = {}) => ({
  form: 1,
  triple: "t",
  files: { "shards/core.a": "c", "shards/db.a": "d", "shards/intl.a": "i", "lithalloc.o": "l", ...change.files },
  licenses: licensesOfShards(change.licenses ?? licenses([0])),
  manifest: { schemaVersion: 1, shards: {
    core: { always: true, requires: [], provides: ["lith:internal:core"], sha256: "c" },
    intl: { always: false, requires: ["core"], provides: [], sha256: "i" },
    db: { always: false, requires: ["core"], provides: ["lith:native:db_sqlite"], sha256: change.files?.["shards/db.a"] ?? "d" },
  } },
  abi: change.abi ?? [{ k: "fn", m: "lith:native:db_sqlite", shard: "db" }],
});
const compare = change => compareBuilds(build(), build(change), "c");

describe("what two builds say", () => {
  it("narrows a change to the modules of the shards that differ", () => {
    assert.deepEqual(compare(), { base: "c", all: null, keys: [], licenses: false });
    assert.deepEqual(compare({ files: { "shards/db.a": "D" } }).keys, ["lith:native:db_sqlite"]);
    assert.deepEqual(compare({ abi: [{ k: "fn", m: "lith:native:db_sqlite", name: "n", shard: "db" }] }).keys, ["lith:native:db_sqlite"]);
  });

  it("narrows nothing for a difference that any program can meet", () => {
    for (const path of ["shards/core.a", "shards/intl.a", "lithalloc.o"]) assert.notEqual(compare({ files: { [path]: "x" } }).all, null, path);
    assert.notEqual(compare({ abi: [{ k: "abi", shard: "db" }] }).all, null);
    assert.notEqual(compareBuilds({ ...build(), form: 0 }, build(), "c").all, null);
  });

  it("takes the licences of a shard for a part of it, whatever their numbers", () => {
    const { packages, ...rest } = licenses([0]);
    const renumbered = { ...rest, packages: packages.toReversed(), sets: [[0, 1], [1]], shards: { core: [1], intl: [1], db: [1] } };
    assert.deepEqual(compare({ licenses: renumbered }), { base: "c", all: null, keys: [], licenses: false });
    const verdict = compare({ licenses: licenses([1]) });
    assert.deepEqual(verdict, { base: "c", all: null, keys: ["lith:native:db_sqlite"], licenses: true });
    const impact = analyzeImpact(["crates/lith-db-sqlite/src/lib.rs"], REPO_ROOT, undefined, verdict);
    assert.equal(nodeFileInScope("packages/compiler/test/driver-licenses.test.mjs", "all", impact), true);
  });

  it("judges a crate by the verdict, but not one that users build their own crates with", () => {
    const verdict = { base: "c", all: null, keys: ["lith:native:db_sqlite"], licenses: false };
    const narrow = analyzeImpact(["crates/lith-db-sqlite/src/lib.rs"], REPO_ROOT, undefined, verdict);
    assert.equal(narrow.affectedPackages.has("db"), true);
    assert.equal(narrow.affectedPackages.has("compiler"), false);
    assert.equal(narrow.domains.cargo.run, true);
    const untouched = analyzeImpact(["crates/lith-db-sqlite/src/lib.rs"], REPO_ROOT, undefined, { base: "c", all: null, keys: [], licenses: false });
    // its own cargo tests run whatever the build says
    assert.equal(untouched.affectedCrates.has("lith-db-sqlite"), true);
    // a file that is no compiled source stays with the rules on paths
    assert.equal(analyzeImpact(["crates/lapis/style-fields.json"], REPO_ROOT, undefined, { base: "c", all: null, keys: [], licenses: false }).affectedPackages.has("lapis"), true);
    assert.equal(untouched.affectedPackages.size, 0);
    assert.equal(analyzeImpact(["crates/lith-core/src/lib.rs"], REPO_ROOT, undefined, verdict).affectedPackages.has("compiler"), true);
    // a verdict that proves nothing leaves the rules on paths as they are
    const path = ["crates/lith-db-sqlite/src/lib.rs"];
    assert.deepEqual(analyzeImpact(path, REPO_ROOT, undefined, { ...verdict, all: "x" }).affectedPackages, analyzeImpact(path).affectedPackages);
  });
});

describe("what tests reach without a dependency in package.json", () => {
  const selects = (changed, test) => nodeFileInScope(test, "all", analyzeImpact([changed]));

  it("selects a test that imports or names a changed package", () => {
    assert.equal(selects("packages/lapis-primitives/src/components/toggles.tsx", "packages/lapis/test/ui/components-controls.test.mjs"), true);
    assert.equal(selects("packages/db/src/index.ts", "packages/compiler/test/e2e-app-lapis.test.mjs"), true);
    assert.equal(selects("packages/db/src/index.ts", "packages/compiler/test/driver-watch-e2e.test.mjs"), false);
    // it builds test/host/native-primitives.ts, which imports the package
    assert.equal(selects("packages/lapis-primitives/src/components/toggles.tsx", "packages/lapis/test/host/native-primitives.test.mjs"), true);
  });

  it("selects a test that builds an example which imports a changed package", () => {
    // examples/lapis-motion imports @lapisui/core
    assert.equal(selects("packages/lapis/src/index.ts", "packages/compiler/test/driver-shards.test.mjs"), true);
  });

  it("selects a test that builds a changed crate with cargo", () => {
    const verdict = { base: "c", all: null, keys: [], licenses: false };
    const impact = analyzeImpact(["crates/lith-dbus/src/message.rs"], REPO_ROOT, undefined, verdict);
    assert.equal(nodeFileInScope("packages/bindgen-dbus/test/e2e.test.mjs", "all", impact), true);
    assert.equal(nodeFileInScope("packages/camera/test/linux.test.mjs", "all", impact), true);
  });

  it("runs the tests of a package whose test programs import such a program of another one", () => {
    // packages/camera/test/read-qr.ts is such a program; a tsconfig of lapis-kit names a program that imports it
    const verdict = { base: "c", all: null, keys: ["lith:native:barcode"], licenses: false };
    const impact = analyzeImpact(["crates/lith-barcode/src/read.rs"], REPO_ROOT, undefined, verdict);
    assert.equal(nodeFileInScope("packages/lapis-kit/test/skins.test.mjs", undefined, impact), true);
  });

  it("runs the inspector's suites for a change of what programs are built with", () => {
    assert.equal(analyzeImpact(["packages/compiler/src/emit/debug/m5-debug.ts"]).domains.inspect.run, true);
  });
});

describe("what tests read outside their package", () => {
  const selects = (changed, test) => nodeFileInScope(test, "all", analyzeImpact([changed]));

  it("selects a test that imports or names a changed file of tests/ or examples/", () => {
    assert.equal(selects("tests/wpt/encoding/encodings.ts", "packages/std/test/wpt-encoding.test.mjs"), true);
    assert.equal(selects("tests/bindgen/loopback.mjs", "packages/bindgen-windows/test/loopback.test.mjs"), true);
    assert.equal(selects("examples/tsconfig.base.json", "packages/compiler/test/driver-shards.test.mjs"), true);
  });

  it("selects a test that imports a changed helper of another package's tests", () => {
    assert.equal(selects("packages/bindgen-android/test-support/e2e.mjs", "packages/webview/test/android.test.mjs"), true);
  });
});
