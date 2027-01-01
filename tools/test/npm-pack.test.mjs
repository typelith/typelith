// What is packed for npm. How it is published is in publish.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { packAll, packageProblems, tarball, unpack } from "../build/npm-pack.mjs";
import { npmSet } from "../build/npm-set.mjs";
import { licenseOf } from "../lib/licensing.mjs";

const root = resolve(import.meta.dirname, "../.."), set = npmSet(root), names = new Set(set.map(p => p.name));
const text = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));

test("the set has what its packages need, each after what it needs", () => {
  const seen = new Set(), circle = new Set(["@lapisui/core", "@lapisui/compiler"]); // these two need each other
  for (const { name, manifest } of set) {
    for (const [needed, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) if (range.startsWith("workspace:") && !(circle.has(name) && circle.has(needed))) assert.ok(seen.has(needed), `${name} before ${needed}`);
    seen.add(name);
  }
});

test("every package is fit to be published, and the same sources give the same bytes", () => {
  const options = { version: "0.1.0-main.7.g1234567", lith: "0.1.0-main.6.gabcdef0", contract: "c" }, first = packAll(root, options), second = packAll(root, options);
  assert.deepEqual(first.map(p => p.name), [...names]);
  for (const [i, { name, manifest, files }] of first.entries()) {
    assert.deepEqual(tarball(files), tarball(second[i].files), name);
    assert.deepEqual([...unpack(tarball(files)).keys()].sort(), [...files.keys()].sort());
    assert.equal(manifest.engines.lith, ">=0.1.0-main.6.gabcdef0");
    assert.deepEqual(manifest.lith?.android, set[i].manifest.lith?.android, name);
    assert.equal(JSON.stringify(manifest).includes("workspace:"), false, name);
    const license = licenseOf(root, relative(root, set[i].dir).replaceAll("\\", "/"));
    assert.equal(manifest.license, license.id, name);
    assert.ok(files.get("LICENSE").equals(license.text), name + ": LICENSE is not the text of " + license.id);
    if (manifest.license !== "MIT" && [...files.values()].some(data => data.toString("utf8").startsWith("// SPDX-License-Identifier: MIT\n"))) {
      assert.deepEqual(files.get("LICENSE-MIT"), readFileSync(resolve(import.meta.dirname, "../../LICENSES/MIT.txt")), name);
    }
    for (const field of ["private", "scripts", "devDependencies"]) assert.equal(manifest[field], undefined, `${name} ${field}`);
    for (const [needed, range] of Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })) if (names.has(needed)) assert.equal(range, options.version);
  }
});

test("a package with a test, a missing file or a name of this machine is refused", () => {
  const manifest = { name: "p", exports: { ".": "./src/index.ts" } }, good = { "package.json": manifest, "README.md": "r", LICENSE: "l", "src/index.ts": 'import "./a.js";', "src/a.ts": "export {};" };
  const problems = change => packageProblems(change["package.json"] ?? manifest, new Map(Object.entries({ ...good, ...change }).filter(([, v]) => v !== null).map(([k, v]) => [k, text(v)])));
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ "test/a.test.mjs": "", "tsconfig.json": "{}" }), ["test/a.test.mjs is not for users", "tsconfig.json is not for users"]);
  assert.deepEqual(problems({ LICENSE: null }), ["no LICENSE"]);
  assert.deepEqual(problems({ "src/a.ts": null }), ["src/index.ts imports ./a.js, which is not there"]);
  assert.deepEqual(problems({ "package.json": { ...manifest, imports: { "#host": { default: "./src/host.ts" } } } }), ["package.json names ./src/host.ts, which is not there"]);
  const swift = { "package.json": { ...manifest, files: ["src/glue.swift", "bindgen/darwin/Panel.swift"] }, "src/glue.swift": "", "bindgen/darwin/Panel.swift": "" };
  assert.deepEqual(problems(swift), []);
  for (const path of ["src/glue.swift", "bindgen/darwin/Panel.swift"]) {
    assert.deepEqual(problems({ ...swift, [path]: null }), [`package.json names ${path}, which is not there`]);
  }
  for (const path of ["bindgen/darwin/Other.swift", "bindgen/darwin/gen-swift.sh"]) {
    assert.deepEqual(problems({ ...swift, [path]: "" }), [`${path} is not for users`]);
  }
  assert.deepEqual(problems({ "src/a.ts": 'import type { X } from "other/sub";' }), ["src/a.ts imports other, which package.json does not name"]);
  assert.deepEqual(problems({ "package.json": { ...manifest, exports: { ".": { types: "./src/index.ts", lith: "./src/index.ts" } } } }), [". of `exports` has `types` before `lith`"]);
  assert.match(problems({ "src/a.ts": `export const dir = "/home/somebody/work/lith";` })[0], /^src\/a\.ts names this machine/);
});

test("what is packed runs in Node as JavaScript and compiles in a project with any options", () => {
  const packed = new Map(packAll(root, { version: "1.0.0", lith: "1.0.0" }).map(p => [p.name, p])), read = (name, path) => packed.get(name).files.get(path).toString("utf8");
  for (const { name, files } of packed.values()) for (const [path, data] of files) if (/(?<!\.d)\.tsx?$/.test(path)) assert.doesNotMatch(data.toString("utf8"), /^(import|export) .* from ["']\.[^"']*(?<!\.d)\.tsx?["']/m, name + " " + path);
  assert.match(read("@typelith/i18n", "compiler/transform.mjs"), /from '\.\/edits\.js'/);
  assert.doesNotMatch(read("@typelith/i18n", "compiler/edits.js"), /\binterface\b/);
  assert.deepEqual(packed.get("@typelith/i18n").manifest.exports["./compiler/edits"], { lith: "./compiler/edits.ts", typelith: "./compiler/edits.ts", types: "./compiler/edits.ts", default: "./compiler/edits.js" });
  // sources that reach into the checkout stay at home
  assert.equal(packed.get("@lapisui/compiler").files.has("src/transform.ts"), false);
});
