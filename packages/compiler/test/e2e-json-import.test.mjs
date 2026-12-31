// A JSON file is a module of its data. The corpus programs own/json-import* hold the forms; here are those that need files of their own:
// a package in node_modules, a large and a deeply nested file, and an import of the type only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const root = join(import.meta.dirname, "../../..");

function build(files) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), "lith-json-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(tmp.path, name, ".."), { recursive: true });
    writeFileSync(join(tmp.path, name), text);
  }
  const env = { ...process.env, LITH_HOME: execFileSync(process.execPath, ["tools/lith-native.mjs", "prefix"], { cwd: root, encoding: "utf8" }).trim() };
  const exe = join(tmp.path, "program");
  const built = spawnSync(nativeLith(), ["build", "--release", join(tmp.path, "main.ts"), "-o", exe], { cwd: tmp.path, env, encoding: "utf8" });
  return { built, exe, dir: tmp.path, [Symbol.dispose]: () => tmp.remove() };
}

/** The program prints what it prints on Node. */
function same(files) {
  using p = build(files);
  assert.equal(p.built.status, 0, p.built.stderr);
  const node = execFileSync(process.execPath, [join(p.dir, "main.ts")], { encoding: "utf8" });
  assert.equal(execFileSync(p.exe, { encoding: "utf8" }), node);
}

const manifest = JSON.stringify({ name: "app", type: "module" });

test("a JSON file through the exports of a package", () => same({
  "package.json": manifest,
  "node_modules/settings/package.json": JSON.stringify({ name: "settings", type: "module", exports: { "./server": "./server.json" } }),
  "node_modules/settings/server.json": JSON.stringify({ port: 80, hosts: ["a", "b"] }),
  "main.ts": 'import server from "settings/server" with { type: "json" };\nconsole.log(server, server.hosts.join("+"));\n',
}));

test("a large and a deeply nested file", () => {
  let deep = "0";
  for (let i = 0; i < 100; i++) deep = i % 2 ? `[${deep}]` : `{ "in": ${deep} }`;
  same({
    "package.json": manifest,
    "large.json": JSON.stringify(Array.from({ length: 20000 }, (_, id) => ({ id, name: "item " + id, tags: ["a"] }))),
    "deep.json": deep,
    "main.ts": 'import large from "./large.json" with { type: "json" };\nimport deep from "./deep.json" with { type: "json" };\n'
      + "console.log(large.length, large[19999]?.name, JSON.stringify(deep).length);\n",
  });
});

test("a file that is imported for its type only leaves nothing in the program", () => {
  using p = build({
    "package.json": manifest,
    "shape.json": JSON.stringify({ marker: "only-the-type-is-wanted" }),
    "main.ts": 'import type shape from "./shape.json";\nconst s: typeof shape = { marker: "kept" };\nconsole.log(s.marker);\n',
  });
  assert.equal(p.built.status, 0, p.built.stderr);
  assert.ok(!readFileSync(p.exe).includes("only-the-type-is-wanted"));
});

// TypeScript types the namespace as the data, Node gives it the default alone: a program that relied on either would be wrong.
test("a namespace import of a JSON file is refused", () => {
  using p = build({
    "package.json": manifest,
    "list.json": "[1]",
    "main.ts": 'import * as list from "./list.json" with { type: "json" };\nexport * as again from "./list.json" with { type: "json" };\nconsole.log(list);\n',
  });
  assert.match(p.built.stderr, /main\.ts:1:8: error TSS1095/);
  assert.match(p.built.stderr, /main\.ts:2:8: error TSS1095/);
});
