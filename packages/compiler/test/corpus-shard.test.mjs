import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle, frames, isolationReason, shards } from "../../../tools/corpus/shard-bundler.mjs";
import { nodeRun } from "../../../tools/corpus/reference.mjs";
import { parseDirectives, selectCases } from "../../../tools/corpus/cases.mjs";
import * as shims from "../../../tools/corpus/shims.mjs";

test("balanced shards preserve order and include the tail exactly once", () => {
  for (const n of [1, 150, 250, 386, 501, 10000]) {
    const input = Array.from({ length: n }, (_, i) => i);
    const groups = shards(input);
    assert.deepEqual(groups.flat(), input);
    assert.ok(groups.every(g => g.length <= 250 && (n < 150 || g.length >= 150)));
  }
});

test("a corpus selection without programs, or with a name that is none, is not a pass", () => {
  const all = ["own/a", "own/ab", "own/c"].map(name => ({ name })), names = o => selectCases(all, o).selected.map(c => c.name);
  assert.deepEqual(names({ filter: "own/a" }), ["own/a", "own/ab"]);
  assert.deepEqual(names({ only: new Set(["own/a"]), filter: "c" }), ["own/a"]);
  assert.deepEqual(names({ keep: c => c.name !== "own/ab" }), ["own/a", "own/c"]);
  assert.match(selectCases(all, { only: new Set(["own/a", "own/x"]) }).problem, /own\/x$/);
  for (const none of [{ filter: "zz" }, { only: new Set() }, { only: new Set(["own/c"]), keep: () => false }]) assert.ok(selectCases(all, none).problem);
  assert.equal(selectCases(all, {}).problem, undefined);
});

test("one Node process isolates repeated bindings and continues after an exception", t => {
  const dir = mkdtempSync(join(tmpdir(), "shard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = [
    'const x = 1; console.log(x); throw new TypeError("stop");',
    'const x = 2; console.log("😀", x);',
    'function id<T>(value: T) { return value; } console.log(id(3));',
  ];
  const cases = source.map((text, i) => {
    const file = join(dir, i + ".ts");
    writeFileSync(file, text);
    return { name: String(i), file };
  });
  const shard = bundle(cases);
  for (const [name, text] of shard.modules) writeFileSync(join(dir, name), text);
  const file = join(dir, "main.ts");
  writeFileSync(file, shard.source);
  const result = nodeRun({ file, directives: parseDirectives(""), suite: ".", timeoutMs: 5000 }, shims, dir);
  assert.equal(result.code, 0);
  assert.deepEqual(frames(result.stdout, shard.marker, 3).map(r => [r.status, r.stdout.toString()]),
    [["ERR TypeError", "1\n"], ["OK", "😀 2\n"], ["OK", "3\n"]]);
});

test("verbatim programs keep classes, module scope and exports to themselves", t => {
  const dir = mkdtempSync(join(tmpdir(), "shard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cases = [
    `const x = 1; class A { v = x; } console.log(new A().v);`,
    `export const x = 2; function f(): number { return x; } f.tag = 3; console.log(f(), f.tag);`,
    `const x = 4; console.log(x);`,
  ].map((text, i) => {
    const file = join(dir, i + ".ts");
    writeFileSync(file, text);
    return { name: String(i), file };
  });
  const shard = bundle(cases, true);
  for (const [i, c] of cases.entries()) assert.equal(shard.modules.get(`case_${i}.ts`), readFileSync(c.file, "utf8"));
  for (const [name, text] of shard.modules) writeFileSync(join(dir, name), text);
  const file = join(dir, "main.ts");
  writeFileSync(file, shard.source);
  const result = nodeRun({ file, directives: parseDirectives(""), suite: ".", timeoutMs: 5000 }, shims, dir);
  assert.equal(result.code, 0);
  assert.deepEqual(frames(result.stdout, shard.marker, 3).map(r => [r.status, r.stdout.toString()]), [["OK", "1\n"], ["OK", "2 3\n"], ["OK", "4\n"]]);
});

test("truncated, reordered, duplicate and trailing output never pass", () => {
  for (const text of ["", "tag 0 OK", "tag 1 OK\n", "tag 0 OK\ntag 0 OK\n", "tag 0 OK\nextra"]) {
    assert.throws(() => frames(Buffer.from(text), "tag", 1));
  }
});

test("process and async cases are identified before building", () => {
  const c = { file: "/no-package/test.ts", outcome: "ok", expectedFile: "test.expected", directives: parseDirectives("") };
  assert.equal(isolationReason(c, "console.log(1)"), undefined);
  assert.equal(isolationReason(c, "setTimeout(() => {}, 0)"), "async or global");
  assert.equal(isolationReason({ ...c, io: true }, ""), "process settings");
  assert.equal(isolationReason({ ...c, ffiLibrary: "libdemo.so" }, "", true), "process settings");
  assert.equal(isolationReason({ ...c, outcome: "uncaught" }, "", true), "process outcome");
  assert.equal(isolationReason(c, "import { a } from './a.js'; a();", true), "several files");
  const deviation = { ...c, directives: { ...c.directives, deviation: "D32" } };
  for (const [program, source, reason] of [[c, "class A {}", "class scope"], [c, "class A {} export { A };", "module"], [deviation, "", "non-Node outcome"]]) {
    assert.equal(isolationReason(program, source), reason);
    assert.equal(isolationReason(program, source, true), undefined);
  }
});
