// BUGS5-1: a TypeScript diagnostic in a std module is an internal error that fails the whole compile and names the std
// file and the diagnostic; the module must not silently become empty (which surfaced only as a backend ICE
// "class ... is not in the program's class table"). With the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LITH_TSCONFIG, openFresh } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STD_ROOT = resolve(HERE, "../../std");
describe("std module diagnostics are internal errors", () => {
  it("a diagnostic in a std module the program does not use still fails the compile, naming file and code", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-std-diag-"));
    const root = realpathSync(tmp.path);
    const std = join(root, "std");
    cpSync(STD_ROOT, std, { recursive: true, dereference: true });
    writeFileSync(join(std, "src", "zz-broken.ts"), 'export const brokenStd: number = "not a number";\n');
    appendFileSync(join(std, "src", "index.ts"), 'export * from "./zz-broken.js";\n');
    const app = join(root, "app");
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts"] }));
    writeFileSync(join(app, "main.ts"), 'console.log("x");\n');
    const session = openFresh(app, { stdRoot: std }, { stdClosure: true });
    try {
      const out = await session.compile();
      assert.equal(out.ok, false);
      const d = out.diagnostics.find((x) => x.file.endsWith("zz-broken.ts"));
      assert.ok(d !== undefined, JSON.stringify(out.diagnostics));
      assert.equal(d.code, "TS2322");
      assert.match(d.message, /^\[ICE\] std module .*zz-broken\.ts: TS2322 /);
    } finally {
      await session.dispose();
    }
  });
});
