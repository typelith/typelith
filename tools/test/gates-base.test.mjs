// What is compared with the base commit as data, not by its path: the lock file, rows of the catalogue, and the built runtime.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { cargoChanges, changedImporters, changedSuites } from "../gates/base.mjs";
import { REPO_ROOT, select } from "../gates/scope.mjs";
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

it("lints of the root manifest of Cargo are told from what a crate is built with", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gates-cargo-"));
  const file = join(dir.path, "Cargo.toml"), git = (...args) => execFileSync("git", ["-C", dir.path, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  const manifest = '[workspace]\nmembers = ["a"]\n\n[workspace.lints.rust]\nunused = "deny"\n\n[profile.release]\nlto = true\n';
  writeFileSync(file, manifest);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  for (const [text, expected] of [["# a comment\n" + manifest, []], [manifest.replace("deny", "warn"), ["workspace.lints.rust"]], [manifest.replace("true", "false"), undefined],
    [manifest.replace("deny", "warn").replace('"a"', '"a", "b"'), undefined]]) {
    writeFileSync(file, text);
    assert.deepEqual(cargoChanges(dir.path, "HEAD"), expected, text);
  }
});

it("a row of the catalogue concerns its own suite", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gates-rows-"));
  const file = join(dir.path, "tools/gates/catalogue.mjs"), git = (...args) => execFileSync("git", ["-C", dir.path, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const catalogue = (...rows) => `export const SUITES = [${rows.map(([id, pattern]) => `{ id: "${id}", tests: /${pattern}/ }`).join(",")}];\n`;
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(join(dir.path, "packages/a"), { recursive: true });
  writeFileSync(join(dir.path, "packages/a/package.json"), "{}");
  writeFileSync(file, catalogue(["a/a", "a"], ["b/b", "b"]));
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  writeFileSync(file, catalogue(["a/a", "a"], ["b/b", "c"], ["d/d", "d"]));
  assert.deepEqual(changedSuites(dir.path, "HEAD").map(({ id }) => id), ["b/b", "d/d"]);
});

it("a change of the catalogue that cannot be told by its rows runs everything", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gates-catalogue-"));
  const root = join(dir.path, "tree"), file = join(root, "tools/gates/catalogue.mjs");
  execFileSync("git", ["clone", "-q", "--shared", REPO_ROOT, root]);
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"), "junction");
  const text = readFileSync(file, "utf8"), row = text.replace("the type operations agree with the model", "another text");
  const choose = changed => { writeFileSync(file, changed); return select(["tools/gates/catalogue.mjs"], { root, base: "HEAD" }); };
  assert.notEqual(row, text);
  const one = choose(row);
  assert.deepEqual([one.all, one.why.get("lean/types")], [undefined, "its row in the catalogue"]);
  assert.match(choose(row + "\nexport const ANOTHER = 1;\n").all, /more than its rows/);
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
    assert.equal(select(["crates/lith-db-sqlite/src/lib.rs"], { built: verdict }).files.has("packages/compiler/test/driver-licenses.test.mjs"), true);
  });

  it("a crate is judged by what was built of it, and tested by cargo for its sources", () => {
    const path = "crates/lith-db-sqlite/src/lib.rs", sqlite = "packages/db/test/e2e-sqlite.test.mjs", native = "packages/image/test/native.test.mjs";
    const verdict = (...keys) => ({ base: "c", all: null, keys, licenses: false }), judged = (changed, built) => select([changed], { built });
    assert.equal(judged(path, verdict("lith:native:db_sqlite")).files.has(sqlite), true);
    const same = judged(path, verdict());
    assert.deepEqual([same.files.has(sqlite), same.suites.has("compiler/corpus-dev"), same.crates.has("lith-db-sqlite"), same.suites.has("rust/members")], [false, false, true, true]);
    // what the runtime of every program is made of, too
    assert.equal(judged("crates/lith-core/src/lib.rs", verdict()).files.has(sqlite), false);
    assert.equal(judged("crates/lith-core/src/lib.rs", verdict("lith:native:image")).files.has(native), true);
    // and not a file that something else reads beside the build
    assert.equal(judged("packages/std/src/text/hex.ts", verdict()).files.has(sqlite), true);
    // a verdict that tells nothing narrows nothing
    assert.deepEqual([...judged(path, { ...verdict(), all: "x" }).files], [...select([path]).files]);
  });
});
