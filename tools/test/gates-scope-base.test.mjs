// What scope.mjs reads against the base commit: gone packages, the lock file and rows of the catalogue.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { changedImporters } from "../gates/base.mjs";
import { REPO_ROOT, analyzeImpact, nodeFileInScope } from "../gates/scope.mjs";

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

