// Determinism gate: the TIR a resident the checker process writes after several rounds of updateSnapshot is byte-identical to what a new process writes on a cold start
// for the same sources; the HIR the frontend recomputes incrementally in the resident session is byte-identical to a cold start too.
//
// Method: the project holds N slot files (rotating the samples of fixtures/checker) and a pair of mutually importing lib.ts / use.ts (changing exported types each round). The resident session
// cold compiles round 0, then each round rewrites all files and compiles incrementally with changes (the checker goes through updateSnapshot, the checker carries state of earlier rounds); the last round's
// content differs from all earlier rounds, so the resident process writes TIR for every file again in the last round. Then a new process and session cold compile the last round's content, comparing per file
// the raw bytes of the lithEmitTir responses and the HIR sections (encodeTreeSeg). A run with the std program closure also guards that std files leaving this round's module graph
// are not reported to the checker as deletions (which would leave the std export index incomplete every other round and drop std modules from HIR). Runs in the node-tests of gates.mjs --full; reports "NOT RUN" without the native lith.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeTreeSeg, viewUint8 } from "../src/hir/index.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession } from "../src/fe/index.ts";
import { LITH_TSCONFIG, recordingChecker } from "./support/front-end.mjs";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "checker");
const STD_ROOT = resolve(HERE, "../../std");
const SAMPLES = ["class", "generic-class", "generic-values", "type-args", "tuple", "async", "generator", "optchain", "accessors", "obj-methods"];
// Samples whose front-end lowering calls std's language items (accessors: `@lang staticDataSet` for `Temp.count++`). Without
// std in the program t5 reports the missing language item, so only the std variant rotates them.
const NEEDS_STD = new Set(["accessors"]);
const SLOTS = 6;
const ROUNDS = 4; // round 0 cold, rounds 1..3 updateSnapshot

const LIB = [
  `export interface Shape { w: number }\nexport function area(s: Shape): number { return s.w; }\n`,
  `export interface Shape { w: number; h: number }\nexport type Pair<T> = [T, T];\nexport function area(s: Shape): number { return s.w * s.h; }\n`,
  `export type Shape = { w: number; h: number; tag: "rect" | "sq" };\nexport class Grid<T> {\n  cells: T[];\n  constructor(cells: T[]) { this.cells = cells; }\n}\nexport function area(s: Shape): number { return s.tag === "sq" ? s.w * s.w : s.w * s.h; }\n`,
  `export interface Shape { w: number; h: number; name?: string }\nexport function twice<T>(x: T): [T, T] { return [x, x]; }\nexport function area(s: Shape): number { return s.w * s.h; }\n`,
];
const USE = [
  `import { area, type Shape } from "./lib.ts";\nconst s: Shape = { w: 2 };\nconsole.log(area(s));\n`,
  `import { area, type Pair, type Shape } from "./lib.ts";\nconst s: Shape = { w: 2, h: 3 };\nconst p: Pair<number> = [area(s), 1];\nconsole.log(p[0], p[1]);\n`,
  `import { Grid, area, type Shape } from "./lib.ts";\nconst s: Shape = { w: 2, h: 3, tag: "sq" };\nconst g = new Grid<number>([area(s)]);\nconsole.log(g.cells.length);\n`,
  `import { area, twice, type Shape } from "./lib.ts";\nconst s: Shape = { w: 2, h: 3 };\nconst t = twice(area(s));\nconsole.log(t[0] + t[1], s.name ?? "none");\n`,
];

function roundFiles(r, stdClosure) {
  const samples = stdClosure ? SAMPLES : SAMPLES.filter((name) => !NEEDS_STD.has(name));
  const files = { "lib.ts": LIB[r], "use.ts": USE[r] };
  for (let k = 0; k < SLOTS; k++) {
    const name = samples[(k + r) % samples.length];
    files[`slot${k}.ts`] = `${readFileSync(join(FIXTURES, `${name}.ts`), "utf8")}\n// round ${r}\n`;
  }
  return files;
}

function makeProject(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-det-")));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: LITH_TSCONFIG,
    compilerOptions: { moduleDetection: "force", lib: ["esnext", "lith.web"], allowImportingTsExtensions: true, noEmit: true },
    files: Object.keys(files),
  }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function openSession(dir, checker, opts) {
  return createFrontendSession(
    { tsconfigPath: join(dir, "tsconfig.json"), stdRoot: STD_ROOT },
    { fs: createNodeReadonlyFs(), checker, cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    opts,
  );
}

function bytesOf(seg) {
  const buf = seg.backing();
  return Buffer.from(viewUint8(buf));
}

function hirBytes(out) {
  return new Map([...out.hirModules].map(([mod, seg]) => {
    const buf = encodeTreeSeg(seg);
    return [mod, viewUint8(buf, 0, buf.byteLength)];
  }));
}

function diagText(out) {
  return (out.diagnostics ?? []).map((d) => `${d.code} ${d.file ?? ""}:${d.line ?? "?"} ${d.message}`).join("\n");
}

describe("checker determinism: rounds of updateSnapshot in a resident session are byte-identical to a cold start", () => {
  for (const stdClosure of [false, true]) it(`${ROUNDS} rounds (${SLOTS} rotating slots + lib/use import pair${stdClosure ? ", with std program closure" : ""}), TIR and HIR`, async () => {
    const opts = { stdClosure };
    const residentDir = makeProject(roundFiles(0, stdClosure));
    const final = roundFiles(ROUNDS - 1, stdClosure);
    const coldDir = makeProject(final);
    const resident = recordingChecker(residentDir);
    const cold = recordingChecker(coldDir);
    try {
      const session = openSession(residentDir, resident.checker, opts);
      let out;
      try {
        for (let r = 0; r < ROUNDS; r++) {
          resident.rec.round = r;
          const files = roundFiles(r, stdClosure);
          if (r > 0) for (const [name, text] of Object.entries(files)) writeFileSync(join(residentDir, name), text);
          out = await (r === 0 ? session.compile() : session.compile(Object.keys(files).map((name) => ({ path: join(residentDir, name), kind: "update" }))));
          assert.equal(out.ok, true, `resident round ${r} failed: \n${diagText(out)}`);
        }
      } finally {
        await session.dispose();
      }
      assert.equal(resident.rec.calls.get("createSnapshot"), 1, "the resident process creates one snapshot");
      // each later round goes through updateSnapshot (with the std program closure, its second pass adds std modules to the module graph, updating once more in the same round)
      const updates = resident.rec.calls.get("updateSnapshot") ?? 0;
      assert.ok(stdClosure ? updates >= ROUNDS - 1 : updates === ROUNDS - 1, `updateSnapshot ${updates} times`);

      const coldSession = openSession(coldDir, cold.checker, opts);
      let coldOut;
      try {
        coldOut = await coldSession.compile();
      } finally {
        await coldSession.dispose();
      }
      assert.equal(coldOut.ok, true, `cold start failed: \n${diagText(coldOut)}`);

      // TIR: every file the cold start wrote, the resident process also wrote in the last round, with byte-identical responses (paths mapped to the same-named file of each project directory).
      const rel = (dir, file) => (file.startsWith(dir + "/") ? file.slice(dir.length + 1) : file);
      const residentTir = new Map([...resident.rec.tir].map(([f, v]) => [rel(residentDir, f), v]));
      assert.ok(cold.rec.tir.size >= SLOTS + 2);
      for (const [file, c] of cold.rec.tir) {
        const name = rel(coldDir, file);
        const r = residentTir.get(name);
        assert.ok(r !== undefined, `the resident process never wrote TIR for ${name}`);
        if (name in final) assert.equal(r.round, ROUNDS - 1, `${name} : TIR was not written in the last round`);
        assert.ok(bytesOf(r.tirSeg).equals(bytesOf(c.tirSeg)), `${name}: TIR of resident round ${r.round} differs from the cold start`);
      }

      // HIR: the last round's output of the resident session is byte-identical to the cold start, module by module.
      const a = hirBytes(out);
      const b = hirBytes(coldOut);
      assert.deepEqual([...a.keys()], [...b.keys()]);
      for (const [mod, bytes] of b) assert.ok(Buffer.from(a.get(mod)).equals(Buffer.from(bytes)), `${mod}: resident session HIR differs from the cold start`);
    } finally {
      rmSync(residentDir, { recursive: true, force: true });
      rmSync(coldDir, { recursive: true, force: true });
    }
  });
});
