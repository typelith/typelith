// lith:ffi needs "lith.ffi": in tsconfig `lib` for the project's own files, or "lith": { "ffi": true } in the package.json of the dependency that imports it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runLith } from "./support/lith.mjs";

const lith = resolve(import.meta.dirname, "../../..");
const call = `import { DynamicLibrary } from "lith:ffi";\nexport const open = (): unknown => new DynamicLibrary("libc.so.6");\n`;

async function check(t, app, dependency) {
  const dir = mkdtempSync(join(lith, "lith-ffi-cap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
  put("package.json", JSON.stringify({ name: "app", type: "module", ...app.manifest }));
  put("main.ts", app.source ?? `import { open } from "native";\nopen();\n`);
  put("node_modules/native/package.json", JSON.stringify({ name: "native", type: "module", exports: "./index.ts", ...dependency }));
  put("node_modules/native/index.ts", call);
  put("tsconfig.json", JSON.stringify({ extends: join(lith, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"] }));
  return runLith(["check", "--project", join(dir, "tsconfig.json")]);
}

const declares = { lith: { ffi: true } };

test("a package that declares lith.ffi may import lith:ffi in an app that does not", async t => {
  const { code, output } = await check(t, {}, declares);
  assert.equal(code, 0, output);
});

test("a package that does not declare it is still refused", async t => {
  const { code, output } = await check(t, {}, {});
  assert.notEqual(code, 0);
  assert.match(output, /TSS0005.*lith:ffi/);
});

test("the app's own source is still refused, whatever its package.json says", async t => {
  const { code, output } = await check(t, { source: call, manifest: declares }, {});
  assert.notEqual(code, 0);
  assert.match(output, /main\.ts.*TSS0005/);
});
