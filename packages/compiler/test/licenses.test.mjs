import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatLicenses, licenseProblems, packageLicenses, parseLicenses, unlicensed } from "../src/util/licenses.ts";

test("the text: sorted, one text for those who share it, no line of a text taken for a header", () => {
  const text = formatLicenses([
    { name: "zlib", version: "1.3", texts: ["shared\r\n"] },
    { name: "Abc", version: "2.0.0", texts: ["\none  \n==== not a header\n", "two"] },
    { name: "bar baz", version: "1", texts: ["shared"] },
    { name: "zlib", version: "1.3", texts: ["shared"] },
    { name: "none", version: "1", texts: [] },
  ]);
  assert.equal(text, "==== Abc 2.0.0\none\n ==== not a header\n\n==== Abc 2.0.0\ntwo\n\n==== bar baz 1\n==== zlib 1.3\nshared\n");
  assert.deepEqual(parseLicenses(text), [
    { name: "Abc", version: "2.0.0", texts: ["one\n ==== not a header", "two"] },
    { name: "bar baz", version: "1", texts: ["shared"] },
    { name: "zlib", version: "1.3", texts: ["shared"] },
  ]);
  assert.equal(formatLicenses([]), "");
  assert.deepEqual(parseLicenses(""), []);
});

test("LICENSES-*.txt from an external build uses the same format", () => {
  assert.deepEqual(parseLicenses("==== golang.org/x/sys v0.30.0\n\nCopyright 2009\n\n==== Go go1.26\n\nCopyright Go\n"), [
    { name: "Go", version: "go1.26", texts: ["Copyright Go"] }, { name: "golang.org/x/sys", version: "v0.30.0", texts: ["Copyright 2009"] }]);
});

test("npm packages: those with modules in the product, and what ours have of others when it is used", () => {
  const files = {
    "/app/package.json": '{"name":"app"}', "/app/LICENSE": "mine",
    "/app/node_modules/dep/package.json": '{"name":"dep","version":"1.2.3"}', "/app/node_modules/dep/LICENSE.md": "Copyright dep",
    "/app/node_modules/dep/NOTICE": "notice", "/app/node_modules/dep/license.js": "code", "/app/node_modules/dep/esm/package.json": '{"type":"module"}',
    "/app/node_modules/unused/package.json": '{"name":"unused","version":"1.0.0"}', "/app/node_modules/unused/LICENSE": "x",
    "/app/node_modules/bare/package.json": '{"name":"bare","version":"0.1.0"}',
    "/app/node_modules/ours/package.json": '{"name":"ours","version":"0.0.0","private":true}',
    "/app/node_modules/ours/lith-licenses.json": JSON.stringify([
      { name: "Icons", version: "1", file: "i.txt", uses: ["src/s.ts#icons"] }, { name: "Font", version: "2", file: "f.txt", uses: ["src/s.ts#font"] },
      { name: "Port", version: "3", file: "p.txt", uses: ["src/port/"] }]),
    "/app/node_modules/ours/i.txt": "Copyright icons", "/app/node_modules/ours/f.txt": "Copyright font", "/app/node_modules/ours/p.txt": "Copyright port",
  };
  const host = { exists: f => f in files, readText: f => files[f], list: dir => Object.keys(files).filter(f => f.startsWith(dir + "/")).map(f => f.slice(dir.length + 1)).filter(f => !f.includes("/")) };
  const whole = file => ({ file, uses: () => true });
  const { components: found } = packageLicenses(host, [whole("/app/src/main.ts"), whole("/app/node_modules/dep/esm/index.js"), { file: "/app/node_modules/unused/index.js", uses: () => false },
    whole("/app/node_modules/bare/index.js"), { file: "/app/node_modules/ours/src/s.ts", uses: name => name === undefined || name === "icons" }, whole("/app/node_modules/ours/src/port/a.ts")]);
  assert.deepEqual(found, [
    { name: "dep", version: "1.2.3", texts: ["Copyright dep", "notice"] },
    { name: "bare", version: "0.1.0", texts: [] },
    { name: "Icons", version: "1", texts: ["Copyright icons"] },
    { name: "Port", version: "3", texts: ["Copyright port"] },
  ]);
  assert.deepEqual(unlicensed(found), ["bare 0.1.0"]);
});

test("bundled fonts and models: each needs a row of its package or the license of an npm package, and is named otherwise", () => {
  const files = {
    "/app/package.json": '{"name":"app"}', "/app/lith-licenses.json": JSON.stringify([
      { name: "Sans", version: "1", file: "fonts/OFL.txt", uses: ["fonts/sans.otf"] }, { name: "Unused", version: "1", file: "fonts/OFL.txt", uses: ["fonts/unused.otf"] }]),
    "/app/fonts/OFL.txt": "Copyright sans",
    "/app/node_modules/webfont/package.json": '{"name":"webfont","version":"2.0.0"}', "/app/node_modules/webfont/LICENSE": "Copyright webfont",
  };
  const host = { exists: f => f in files, readText: f => files[f], list: dir => Object.keys(files).filter(f => f.startsWith(dir + "/")).map(f => f.slice(dir.length + 1)).filter(f => !f.includes("/")) };
  const asset = (file, used = true) => ({ file, uses: name => used && name === undefined });
  const { components, undeclared } = packageLicenses(host, ["/app/fonts/sans.otf", "/app/fonts/mono.TTF", "/app/voice.onnx", "/app/logo.png", "/app/node_modules/webfont/a.woff2", "/elsewhere/b.ttc"].map(f => asset(f)).concat(asset("/app/dropped.ttf", false)));
  assert.deepEqual(components.map(c => c.name), ["Sans", "webfont"]);
  assert.deepEqual(undeclared, ["/app/fonts/mono.TTF", "/app/voice.onnx", "/elsewhere/b.ttc"]);
  const said = licenseProblems(components, undeclared);
  assert.equal(said.length, 3);
  assert.match(said[0], /no license is declared for the bundled file \/app\/fonts\/mono\.TTF: .*lith-licenses\.json/);
});

test("what lapis has of others: the texts and versions of the files the icons and the font are generated from", () => {
  const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  const rows = JSON.parse(read("lapis/lith-licenses.json"));
  assert.equal(read("lapis/licenses/lucide.txt"), read("lapis-compiler/data/LUCIDE-LICENSE.txt"));
  assert.equal(read("lapis/licenses/lith-mono.txt"), read("lapis-compiler/data/LITH-MONO-LICENSE.txt"));
  assert.equal(rows.find(r => r.name === "Lucide").version, /^# Lucide ([\d.]+)/.exec(read("lapis-compiler/data/lucide.txt"))[1]);
  for (const pkg of ["lapis", "loro", "std"]) for (const row of JSON.parse(read(pkg + "/lith-licenses.json"))) for (const use of row.uses) {
    // The build puts src/a.ts at dist/a.js; it generates icon-data.ts
    const [file, name] = use.replace(/^dist\/(.*)\.js/, "src/$1.ts").split("#");
    if (file === "src/host/native/icon-data.ts") continue;
    assert.ok(name === undefined || read(pkg + "/" + file).includes("export function " + name), use);
    if (!file.endsWith("/")) read(pkg + "/" + file);
    read(pkg + "/" + row.file);
  }
});
