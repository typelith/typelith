import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { carriedLicenses, licenseCatalog, memberPackages, traces } from "../build/licenses.mjs";
import { archiveMetadataArgs } from "../build/liblith-cas.mjs";

const code = text => new TextEncoder().encode(text);
const id = name => "registry#" + name + "@1.0.0";
function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "lith-licenses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const packages = [], nodes = [];
  const add = (name, deps, { source = "registry", license = "MIT", files = { LICENSE: "Copyright " + name }, kind = "lib", ...rest } = {}) => {
    const home = join(dir, name);
    mkdirSync(home);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(home, file)), { recursive: true });
      writeFileSync(join(home, file), text);
    }
    packages.push({ id: id(name), name, version: "1.0.0", source, license, manifest_path: join(home, "Cargo.toml"), targets: [{ name, kind: [kind] }], ...rest });
    nodes.push({ id: id(name), deps: deps.map(d => typeof d === "string" ? { pkg: id(d), dep_kinds: [{ kind: null }] } : { pkg: id(d[0]), dep_kinds: [{ kind: d[1] }] }) });
  };
  return { dir, add, metadata: { packages, resolve: { nodes } } };
}

test("archive metadata uses the selected package with or without features", () => {
  const args = ["--locked", "-p", "app", "--profile", "lith"];
  assert.deepEqual(archiveMetadataArgs(args), { pkg: "app", args: [] });
  assert.deepEqual(archiveMetadataArgs([...args, "--features", "gui,hot", "--features=extra/log"]),
    { pkg: "app", args: ["--features", "app/gui,app/hot,extra/log"] });
  assert.deepEqual(archiveMetadataArgs(["-p", "lith-prebuild", "--features", "superset"]),
    { pkg: "lith-prebuild", args: ["--features", "lith-prebuild/superset"] });
});

test("a custom archive only traces dependencies of its own root", t => {
  const { add, metadata } = project(t);
  add("app", ["direct"], { source: null });
  add("other", ["unrelated"], { source: null });
  add("direct", []);
  add("unrelated", []);
  const member = { data: code("_RNvCs1_6direct3run\0_RNvCs1_9unrelated3run") };
  const packages = memberPackages(new Map([["liblith", [member]]]), new Map(), metadata, id("app"));
  assert.deepEqual([...packages.get(member)], [id("direct")]);
});

test("traces: crates in v0 symbols and packages in panic paths", () => {
  const found = traces(code("_RNvCs9ltgdHTiPiY_4flat3run\0_RNvNtCs1_10serde_json2de\0/cargo/registry/src/index.crates.io-1/memchr-2.7.4/src/x.rs\0"));
  assert.ok(found.names.has("flat") && found.names.has("serde_json"));
  assert.deepEqual([...found.paths], ["memchr-2.7.4"]);
});

test("a member counts for what it has code of; build, test and macro crates never count", t => {
  const { add, metadata } = project(t);
  add("lith-prebuild", ["ours"], { source: null });
  add("ours", ["direct", "elsewhere", "inlined", "derive", ["cc", "build"], ["checks", "dev"]], { source: null });
  add("direct", ["below"]);
  for (const name of ["below", "elsewhere", "inlined", "cc", "checks"]) add(name, []);
  add("derive", ["syn"], { kind: "proc-macro" });
  add("syn", []);
  const a = { name: "a.o", data: code("_RNvCs1_6direct3run") }, b = { name: "b.o", data: code("own code") };
  const c = { name: "c.o", data: code("x") }, d = { name: "d.o", data: code("y") };
  const sources = new Map([[a, id("ours")], [b, id("ours")], [c, id("direct")], [d, id("elsewhere")]]);
  const names = [...memberPackages(new Map([["core", [a, b, c, d]]]), sources, metadata).values()].map(s => [...s].map(x => /#(.*)@/.exec(x)[1]).sort());
  assert.deepEqual(names, [
    ["below", "direct", "inlined", "ours"], // `below` and `inlined` leave no trace anywhere: whoever may have them does
    ["inlined", "ours"],
    ["below", "direct"],
    ["elsewhere"],
  ]);
});

test("the catalog: own files with those of C code, Apache-2.0 without one, our crates' lists, and what is missing", t => {
  const { dir, add, metadata } = project(t);
  add("with-c", [], { files: { "LICENSE-MIT": "Copyright A\r\n", "zstd/COPYING": "Copyright B", "src/license.rs": "code", "tests/LICENSE": "test data" } });
  add("apache", [], { license: "MIT OR Apache-2.0", files: {} });
  add("nothing", [], { license: "MIT", files: {} });
  add("exception", [], { license: "Apache-2.0 WITH LLVM-exception", files: {} });
  add("ours", [], { source: null, files: { "font.txt": "Copyright F" }, metadata: { licenses: { "Some Font 2": "font.txt" } } });
  const doc = join(dir, "share/doc/rust");
  mkdirSync(join(doc, "licenses"), { recursive: true });
  writeFileSync(join(doc, "licenses/Apache-2.0.txt"), "the Apache text");
  writeFileSync(join(doc, "COPYRIGHT-library.html"), '<h2 id="in-tree-files">Files</h2><p>Copyright R &amp; D</p><h2 id="out-of-tree-dependencies">x</h2><h3>📦 memchr-2.7.4</h3><pre>Copyright M</pre>');
  const catalog = licenseCatalog(metadata.packages, dir, "1.99.0");
  catalog.add("core", [new Set([id("with-c"), id("ours")]), new Set([id("apache"), id("nothing"), id("exception"), "std:std", "std:memchr"]), new Set([id("ours")])]);
  const { missing, text } = catalog.json();
  assert.deepEqual(missing, ["nothing 1.0.0", "exception 1.0.0"]);
  const { packages, texts, sets, shards } = JSON.parse(text);
  const row = n => Object.fromEntries(sets[shards.core[n]].map(p => [packages[p].name + " " + packages[p].version, packages[p].texts.map(i => texts[i])]));
  assert.deepEqual(row(0), { "with-c 1.0.0": ["Copyright A", "Copyright B"], "Some Font 2": ["Copyright F"] });
  assert.deepEqual(row(1)["apache 1.0.0"], ["the Apache text"]);
  assert.deepEqual(row(1)["memchr 2.7.4"], ["Copyright M"]);
  assert.match(row(1)["Rust standard library 1.99.0"][0], /Copyright R & D/);
  assert.deepEqual(row(2), { "Some Font 2": ["Copyright F"] });
});

test("the kept texts: each has its source, and each source its text", () => {
  const dir = new URL("../../crates/lith-prebuild/licenses/", import.meta.url);
  for (const s of JSON.parse(readFileSync(new URL("sources.json", dir), "utf8"))) {
    assert.match(s.url, /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\//, s.repository);
    assert.match(readFileSync(new URL(s.file, dir), "utf8"), /copyright|licen[cs]e/i, s.file);
  }
});

test("our own crates give one notice that says where their source is, from a checkout or a registry; a user's crate gives none", t => {
  const { dir, add, metadata } = project(t);
  const repository = "https://github.com/typelith/typelith";
  add("lith-core", [], { source: null, repository, files: {} });
  add("lith-io", [], { repository, files: {} });
  add("app", [], { source: null, files: {} });
  const catalog = licenseCatalog(metadata.packages, dir, "1.99.0");
  catalog.add("core", [new Set([id("lith-core"), id("lith-io")]), new Set([id("app")])]);
  const { packages, texts, sets, shards } = JSON.parse(catalog.json().text);
  assert.deepEqual(packages.map(p => p.name), ["Typelith"]);
  assert.ok(texts[0].includes(repository) && texts[0].includes("Mozilla Public License"));
  assert.deepEqual(shards.core.map(n => sets[n].length), [1, 0]);
});

test("what another tool built into a crate of ours counts for whoever has code of the crate", t => {
  const { dir, add, metadata } = project(t);
  add("node", [], { source: null, files: { "LICENSES-go.txt": "==== Go go1.27\nCopyright Go\n\n==== example.com/wire v1.2.3\nCopyright W\n" } });
  add("other", [], { source: null, files: {} });
  const ran = (name, out) => ({ reason: "build-script-executed", package_id: id(name), out_dir: join(dir, out) });
  const carried = carriedLicenses([ran("node", "node"), ran("other", "other"), ran("other", "gone"), { reason: "compiler-artifact" }]);
  assert.deepEqual([...carried.keys()], [id("node")]);
  const catalog = licenseCatalog(metadata.packages, dir, "1.99.0", carried);
  catalog.add("core", [new Set([id("node")]), new Set([id("other")])]);
  const { packages, sets, shards } = JSON.parse(catalog.json().text);
  assert.deepEqual(shards.core.map(n => sets[n].map(p => packages[p].name + " " + packages[p].version)), [["example.com/wire v1.2.3", "Go go1.27"], []]);
});
