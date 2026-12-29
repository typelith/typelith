import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// Static closure expando properties live in per-Isolate Globals slots (no Heap.static_closure_ext).
// Two concurrent Worker Isolates and the main Isolate share the exact same .rodata static closures
// (`sharedFn` and `holder.method`), mutate expando properties concurrently across an Atomics barrier,
// and verify complete isolation and clean teardown in both dev and release builds.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compileDevObjects } from "../src/driver/pipeline.ts";
import { buildDev } from "./support/build-dev.mjs";
import { link } from "../src/driver/toolchain/link.ts";
import { openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");

const SHARED_TS = `
export function sharedFn(x: number): number {
  return x * 2;
}
sharedFn.tag = "init";
sharedFn.count = 0;

export function setShared(tag: string, count: number): void {
  sharedFn.tag = tag;
  sharedFn.count = count;
}

export const holder = {
  method(): number {
    return 7;
  },
};
`;

const WORKER_TS = `
import { parentPort, workerData } from "lith:worker";
import { sharedFn, setShared, holder } from "./shared.js";

interface Payload {
  sab: SharedArrayBuffer;
  id: number;
  tag: string;
}

const data = workerData as Payload;
const port = parentPort!;
const sync = new Int32Array(data.sab);

// Mutate both a top-level static closure and an object-literal static method closure.
setShared(data.tag, data.id * 10);
const m = holder.method as (() => number) & { label: string };
m.label = "m-" + data.tag;

// Synchronize so both workers and main hold distinct values simultaneously.
Atomics.add(sync, 0, 1);
Atomics.notify(sync, 0);
while (Atomics.load(sync, 1) === 0) Atomics.wait(sync, 1, 0, 10000);

const report = [
  data.tag,
  sharedFn(data.id),
  sharedFn.tag,
  sharedFn.count,
  Object.keys(sharedFn).join(","),
  Object.hasOwn(sharedFn, "tag"),
  m(),
  m.label,
  Object.keys(m).join(","),
  holder.method === m,
].join("|");
port.postMessage(report);
port.close();
`;

const MAIN_TS = `
import { Worker } from "lith:worker";
import { sharedFn, setShared, holder } from "./shared.js";

setShared("main", 99);
const m = holder.method as (() => number) & { label: string };
m.label = "m-main";

const sab = new SharedArrayBuffer(16);
const sync = new Int32Array(sab);

const w1 = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab, id: 1, tag: "w1" } });
const w2 = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sab, id: 2, tag: "w2" } });

const results: string[] = [];
let exited = 0;
function finish(): void {
  if (exited < 2) return;
  results.sort();
  console.log(["main", sharedFn(3), sharedFn.tag, sharedFn.count, Object.keys(sharedFn).join(","), m.label, holder.method === m].join("|"));
  for (const r of results) console.log(r);
}

w1.on("message", (msg: unknown) => { results.push(msg as string); });
w2.on("message", (msg: unknown) => { results.push(msg as string); });
w1.on("exit", (code: unknown) => { if (code !== 0) throw new Error("w1 exit " + String(code)); exited++; finish(); });
w2.on("exit", (code: unknown) => { if (code !== 0) throw new Error("w2 exit " + String(code)); exited++; finish(); });

// Wait until both workers have written their own static-closure expando properties, then release them.
while (Atomics.load(sync, 0) < 2) Atomics.wait(sync, 0, Atomics.load(sync, 0), 10000);
Atomics.store(sync, 1, 1);
Atomics.notify(sync, 1);
`;

const EXPECTED = [
  "main|6|main|99|tag,count|m-main|true",
  "w1|2|w1|10|tag,count|true|7|m-w1|label|true",
  "w2|4|w2|20|tag,count|true|7|m-w2|label|true",
].join("\n") + "\n";

const tools = locateTools(LITH);

describe("Worker expando properties", () => {
  if (tools.missing.length > 0) {
    it("NOT RUN: missing tools", (t) => {
      const msg = `NOT RUN: ${tools.missing.join("; ")}`;
      console.log(msg);
      t.skip(msg);
    });
    return;
  }

  let work;
  let llvm;
  let manifest;
  let allocator;
  let objCache;
  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-e2e-sclo-worker-"));
    objCache = openObjCache(createNodeDriverHost(), join(work, "tier0"), createHash("sha256").update(`e2e-sclo-worker ${tools.libllvm}`).digest("hex"));
    ({ llvm, manifest, allocator } = openNativeTools(LITH, tools, work));
  });
  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  async function checkWorker(out, expected) {
    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });

    const devExe = join(work, "sclo-worker-dev");
    await buildDev({ frontend: out, host, llvm, toolchain, manifest, workDir: join(work, "dev.units"), output: devExe, objCache });

    const relExe = join(work, "sclo-worker-release");
    const builtRel = await compileDevObjects({
      frontend: out, host, llvm, toolchain, manifest, workDir: join(work, "rel.units"), llvmLevel: 2, lowerMir: releaseLowering(), objCache,
    });
    await link(host, toolchain, builtRel.objects, relExe, manifest.links);

    for (const [mode, exe] of [["dev", devExe], ["release", relExe]]) {
      const run = spawnSync(exe, [], { encoding: "utf8", timeout: 60_000 });
      assert.equal(run.status, 0, `${mode} exit code ${run.status}\nstderr: ${run.stderr}`);
      assert.equal(run.stdout, expected, `${mode} stdout mismatch`);
    }
  }

  it("structural similarity alone cannot satisfy a nominal class parameter", async () => {
    await assert.rejects(compileSource(`
      class A { tag = 1; get name(): string { return "A"; } }
      class B { tag = 2; get name(): string { return "B"; } }
      function show(x: A): void { console.log(x.name); }
      show(new B());
    `, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]), /TSS1024/);
  });

  it("structural receivers preserve getter, reflection and own field demand in dev and release", async () => {
    const out = await compileSource(`
      class A { tag = 1; get name(): string { return "A"; } }
      class B { tag = 2; get name(): string { return "B"; } }
      interface Named { readonly name: string; tag: number; }
      function show(x: Named): void {
        console.log(x.name, Reflect.get<string>(x, "name"), "tag" in x, "missing" in x);
      }
      show(new A());
      show(new B());
    `, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
    await checkWorker(out, "A A true false\nB B true false\n");
  });

  it("main + 2 concurrent Workers isolate static closure expando properties in both dev and release", async () => {
    const out = await compileSource(
      MAIN_TS,
      { stdClosure: true },
      { "shared.ts": SHARED_TS, "worker.ts": WORKER_TS },
      undefined,
      ["esnext", "lith.web", "lith"],
    );
    await checkWorker(out, EXPECTED);
  });

  it("round-trips named array properties through postMessage in dev and release", async () => {
    const out = await compileSource(`
      import { Worker } from "lith:worker";
      const w = new Worker(new URL("./worker.ts", import.meta.url));
      const a = [4, 5];
      Reflect.set(a, "tag", ["kept"]);
      Reflect.set(a, "empty", undefined);
      Reflect.set(a, "self", a);
      Reflect.set(a, "match", /(?<word>b)/d.exec("abc"));
      w.on("message", (msg: unknown) => {
        const b = msg as number[];
        console.log(Object.keys(b).join(","), b.join(","), b !== a, Reflect.get<unknown>(b, "self") === b);
        const match = Reflect.get<RegExpExecArray>(b, "match");
        console.log(match.index, match.input, match.groups?.["word"], match.indices?.groups?.["word"] === match.indices?.[1]);
        console.log(Reflect.get<string[]>(b, "tag").join(","), Object.hasOwn(b, "empty"), Reflect.get<unknown>(b, "empty"));
      });
      w.postMessage(a);
      Reflect.set(a, "tag", ["changed"]);
    `, { stdClosure: true }, { "worker.ts": `
      import { parentPort } from "lith:worker";
      const port = parentPort!;
      port.on("message", (m: unknown) => {
        port.postMessage(m);
        port.close();
      });
    ` }, undefined, ["esnext", "lith.web", "lith"]);
    await checkWorker(out, "0,1,tag,empty,self,match 4,5 true true\n1 abc b true\nkept true undefined\n");
  });

  it("no message is lost while a Worker is busy and listens late", async () => {
    const out = await compileSource(`
      import { Worker } from "lith:worker";
      const sent = new Int32Array(new SharedArrayBuffer(4));
      const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: sent });
      w.on("message", (m: unknown) => { console.log(m as string); });
      w.on("messageerror", (e: unknown) => { console.log((e as Error).message); });
      for (let i = 0; i < 5000; i++) w.postMessage({ i });
      Atomics.store(sent, 0, 1);
      Atomics.notify(sent, 0);
    `, { stdClosure: true }, { "worker.ts": `
      import { parentPort, workerData } from "lith:worker";
      const port = parentPort!;
      const sent = workerData as Int32Array;
      let turns = 0;
      const seen: number[] = [];
      const errors: string[] = [];
      function listen(): void {
        port.on("message", (m: unknown) => { seen.push((m as { i: number }).i); report(); });
        port.on("messageerror", (e: unknown) => { errors.push((e as Error).message); report(); });
      }
      function report(): void {
        if (seen.length < 5000 && errors.length === 0) return;
        port.postMessage([seen.length, seen.every((v, i) => v === i), errors.join(";")].join(" "));
        port.close();
      }
      // timers and messages take turns, so by then every message has left the mailbox for its place behind the listener
      function wait(): void {
        if (Atomics.load(sent, 0) === 1) turns++;
        if (turns === 600) listen(); else setTimeout(wait, 0);
      }
      while (Atomics.load(sent, 0) === 0) Atomics.wait(sent, 0, 0, 10000);
      wait();
    ` }, undefined, ["esnext", "lith.web", "lith"]);
    await checkWorker(out, "5000 true \n");
  });

  it("terminating a Worker stops the Workers it started", async () => {
    const out = await compileSource(`
      import { Worker } from "lith:worker";
      const count = new Int32Array(new SharedArrayBuffer(4));
      const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: count });
      w.on("message", (_m: unknown) => {
        void w.terminate().then((code: number) => {
          const last = Atomics.load(count, 0);
          setTimeout(() => { console.log(code, last > 0, Atomics.load(count, 0) === last); }, 100);
        });
      });
    `, { stdClosure: true }, { "worker.ts": `
      import { Worker, parentPort, workerData } from "lith:worker";
      const w = new Worker(new URL("./counter.ts", import.meta.url), { workerData });
      w.on("message", (m: unknown) => { parentPort!.postMessage(m); });
    `, "counter.ts": `
      import { parentPort, workerData } from "lith:worker";
      const count = workerData as Int32Array;
      setInterval(() => { if (Atomics.add(count, 0, 1) === 0) parentPort!.postMessage("counting"); }, 1);
    ` }, undefined, ["esnext", "lith.web", "lith"]);
    await checkWorker(out, "1 true true\n");
  });
});
