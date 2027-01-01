import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSource } from "./support/front-end.mjs";

const type = 'type Needs = { "lith:requirements": Record<string, string[]>; platform?: string };\n';

test("a typed binding contributes data to the build and no executable statements", async () => {
  const source = type + 'const anyName: Needs = { platform: "android", "lith:requirements": { jvmClasses: ["only.in.build"] } };\nexport const x = 1;';
  for (let round = 0; round < 2; round++) {
    const fe = await compileSource(source);
    const key = fe.program.entryModules[0];
    assert.deepEqual(fe.moduleFiles.get(key).native.requires.jvmClasses, ["only.in.build"]);
    const hir = fe.hirModules.get(key);
    assert.equal(hir.declCount, 1);
    assert.equal(hir.getDecl(0).name, "x");
    assert.ok(!Buffer.from(hir.backing().buffer).includes("only.in.build"));
  }
  const ordinary = await compileSource('const anyName = { platform: "android", requires: { jvmClasses: ["ordinary"] } }; console.log(anyName.platform);');
  assert.equal(ordinary.moduleFiles.get(ordinary.program.entryModules[0]).native, undefined);
});

test("a binding must be a private constant with literal data", async () => {
  for (const value of ['get()', '{ jvmClasses: values }', '{ jvmClasses: [values[0]!] }', '{ ...get() }', '{ ["jvmClasses"]: [] }']) {
    await assert.rejects(compileSource(type + 'const values = ["x"]; function get() { return { jvmClasses: values }; }\n' +
      'const request: Needs = { "lith:requirements": ' + value + ' };'), /literal.*main\.ts.*"line":3,"col":[1-9]/i);
  }
  await assert.rejects(compileSource(type + 'const need: Needs = { "lith:requirements": { permissions: ["P"] } };'), /package.json under lith.android/);
  for (const prefix of ["let", "export const"]) {
    await assert.rejects(compileSource(type + prefix + ' request: Needs = { "lith:requirements": {} };'), /private.*const/i);
  }
  await assert.rejects(compileSource(type + 'const request: Needs = { "lith:requirements": {} }; console.log(request.platform);'), /build time/i);
});

test("the imported constructor supplies library names and rejects dynamic paths in a binding", async () => {
  const marker = type + 'const need: Needs = { "lith:requirements": {} };\n';
  const ffi = (arg) => compileSource(marker + 'import { DynamicLibrary as Open } from "lith:ffi";\n' +
    'const path = "demo.so"; const lib = new Open(' + arg + ');', { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
  const fe = await ffi('"demo.so"');
  assert.deepEqual(fe.moduleFiles.get(fe.program.entryModules[0]).native.requires, { libraries: ["demo.so"] });
  await assert.rejects(ffi("path"), /literal.*main\.ts/);
  const ordinary = await compileSource(marker + 'class DynamicLibrary {} const lib = new DynamicLibrary();');
  assert.deepEqual(ordinary.moduleFiles.get(ordinary.program.entryModules[0]).native.requires, {});
});
