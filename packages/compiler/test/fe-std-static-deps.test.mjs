// Real post-t6 reachability reuses the complete std HIR cache without re-emitting TIR.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeTreeSeg, viewUint8 } from "../src/hir/index.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession } from "../src/fe/index.ts";
import { LITH_TSCONFIG, recordingChecker } from "./support/front-end.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STD_ROOT = resolve(HERE, "../../std");

function makeApp(main) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-std-deps-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: LITH_TSCONFIG, compilerOptions: { moduleDetection: "force" }, files: ["main.ts"] }));
  writeFileSync(join(dir, "main.ts"), main);
  return dir;
}

const formatDiags = (diags) => diags.map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"} ${d.message}`).join("\n");

describe("program closure over std: real HIR references", () => {
  it("needs at most one extra module-graph request, emits each file's TIR once and reuses everything when warm", async () => {
    const dir = makeApp(
      'const m = new Map<string, number>([["a", 1]]);\n' +
        "const d: Record<string, number> = { x: 1 };\n" +
        "const ks: string[] = [];\n" +
        "for (const k in d) ks.push(k);\n" +
        'console.log(m.get("a"), JSON.stringify(ks), [3, 1, 2].sort().join(","));\n',
    );
    const { checker, rec } = recordingChecker(dir);
    const session = createFrontendSession(
      { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
      { fs: createNodeReadonlyFs(), checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
      ({ stdClosure: true }),
    );
    try {
      const cold = await session.compile();
      assert.equal(cold.ok, true, formatDiags(cold.diagnostics ?? []));
      // entries' graph and the complete std declaration universe
      assert.equal(rec.calls.get("lithModuleGraph"), 2);
      for (const [file, n] of rec.emitted) assert.equal(n, 1, `${file}: TIR emitted ${n} times`);
      const stdModules = cold.std.modules;
      for (const m of ["std:src/collections/collections.ts", "std:src/serialization/json.ts", "std:src/values/object.ts", "std:src/collections/array.ts", "std:src/text/console.ts"]) {
        assert.ok(stdModules.includes(m), `${m} missing from ${stdModules.join(",")}`);
      }
      // every std module the program's segments reach is in the program (the closure is complete)
      for (const [mod] of cold.hirModules) assert.ok(cold.tirModules.has(mod));

      rec.calls.clear();
      rec.emitted.clear();
      const warm = await session.compile([]);
      assert.equal(warm.ok, true, formatDiags(warm.diagnostics ?? []));
      assert.equal(rec.calls.get("lithModuleGraph"), 1, "warm: entries only; cached std universe graph is reused");
      assert.equal(rec.emitted.size, 0, "warm: no TIR re-emitted");
      assert.deepEqual(warm.std.modules, stdModules);
      assert.deepEqual([...warm.hirModules.keys()], [...cold.hirModules.keys()]);
      const bytes = (seg) => {
        const buf = encodeTreeSeg(seg);
        return Buffer.from(viewUint8(buf, 0, buf.byteLength));
      };
      for (const [mod, seg] of cold.hirModules) assert.ok(bytes(warm.hirModules.get(mod)).equals(bytes(seg)), mod);
    } finally {
      await session.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


it("sideEffects false drops an unused barrel branch and unread top-level const initializer", async () => {
  const dir = makeApp('import { live } from "./pkg/barrel.js"; export const result = live();');
  mkdirSync(join(dir, 'pkg'));
  writeFileSync(join(dir, 'pkg/package.json'), JSON.stringify({ name: 'pure-pkg', sideEffects: false, type: 'module' }));
  writeFileSync(join(dir, 'pkg/barrel.ts'), 'export { live } from "./live.js"; export { dead } from "./dead.js";');
  writeFileSync(join(dir, 'pkg/live.ts'), 'import { dead } from "./dead.js"; const unused = dead(); export function live() { return 7; }');
  writeFileSync(join(dir, 'pkg/dead.ts'), 'export function dead() { return 8; }');
  const { checker } = recordingChecker(dir);
  const session = createFrontendSession({ tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: STD_ROOT },
    { fs: createNodeReadonlyFs(), checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() }, { stdClosure: true });
  try {
    const out = await session.compile();
    assert.equal(out.ok, true, formatDiags(out.diagnostics ?? []));
    assert.ok(out.program.initOrder.includes('pure-pkg:live.ts'));
    assert.ok(!out.program.initOrder.includes('pure-pkg:barrel.ts'));
    assert.ok(!out.program.initOrder.includes('pure-pkg:dead.ts'));
  } finally { await session.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
