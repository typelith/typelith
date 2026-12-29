// The client of the checker over a series of edits: each result is that of a session which starts anew, the memory of released snapshots
// comes back, and a panic costs one checker and nothing else. A native program:
//   lith build packages/compiler/test/tsrs/client.ts --lib <liblith_checker.a> -o client && ./client <root> [<edits>] [<threads>]
import { argv, exit } from "lith:process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "lith:fs";
import * as q from "lith:native:checker";
import { TaskPool } from "../../src/driver/workers/scheduler.ts";
import type { DriverReply, DriverTask } from "../../src/driver/workers/worker-tasks.ts";
import { CheckerClient } from "../../src/fe/checker/client.ts";
import { handleTirTask } from "../../src/fe/checker/emit.ts";
import type { Checker, Node } from "../../src/fe/checker/checker.gen.ts";
import type { TirTask } from "../../src/fe/checker/protocol.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession } from "../../src/fe/index.ts";
import { createNativeReadonlyFs } from "../../../host-native/src/frontend-host.ts";
import { checkerThreads, createNativeWorkerHost } from "../../../host-native/src/worker-pool.ts";

const root = argv[2]!, edits = Number(argv[3] ?? "40"), threads = Number(argv[4] ?? "1");
const dir = realpathSync(mkdtempSync("/tmp/lith-client-"));
let failures = 0;
const check = (ok: boolean, what: string): void => { if (!ok) { failures++; console.log("FAILED", what); } };
const put = (name: string, text: string): string => { writeFileSync(`${dir}/${name}`, text); return `${dir}/${name}`; };
const resident = (): number => Number(/VmRSS:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"))![1]) >> 10;

const pool = threads > 1 ? TaskPool.open<DriverTask, DriverReply>(createNativeWorkerHost().workers, { libllvm: undefined }, threads) : undefined;
const open = (): ReturnType<typeof createFrontendSession> => createFrontendSession(
  { tsconfigPath: `${dir}/tsconfig.json`, stdRoot: `${root}/packages/std` },
  { fs: createNativeReadonlyFs(), checker: new CheckerClient(dir, pool && checkerThreads(pool)), cache: new InMemoryFrontendCacheStore(), workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
  { stdClosure: true },
);
type Output = Awaited<ReturnType<ReturnType<typeof open>["compile"]>>;
/** All that a build goes on with: the HIR of every module, or the diagnostics. */
const same = (a: Output, b: Output): boolean => {
  if (!a.ok || !b.ok) return !a.ok && !b.ok && JSON.stringify(a.diagnostics) === JSON.stringify(b.diagnostics);
  if (a.hirModules.size !== b.hirModules.size) return false;
  for (const [key, seg] of a.hirModules) {
    const x = seg.backing(), other = b.hirModules.get(key);
    if (other === undefined) return false;
    const y = other.backing(), p = new Uint8Array(x.buffer, x.byteOffset, x.byteLength), r = new Uint8Array(y.buffer, y.byteOffset, y.byteLength);
    if (p.length !== r.length || p.some((v, i) => v !== r[i])) return false;
  }
  return true;
};

const lib = (n: number): string => `export interface Row { readonly id: number }\nexport function value(): number { return new Map([["k", ${n}]]).get("k") ?? 0; }\n`;
const shape = (n: number): string => `export type Shape = { readonly kind: "a"; readonly n: number } | { readonly kind: "b${n}"; readonly s: string };\nexport const make = (): Shape => ({ kind: "b${n}", s: "s" });\n`;
put("package.json", '{"name":"client","type":"module"}');
put("tsconfig.json", JSON.stringify({ extends: `${root}/packages/tsconfig/tsconfig.json`, compilerOptions: { lib: ["esnext", "lith.web"], moduleDetection: "force" }, files: ["main.ts"] }));
put("lib.ts", lib(0));
put("shape.ts", shape(0));
put("use.ts", 'import { make } from "./shape.js";\nexport const show = (): string => { const s = make(); return s.kind === "a" ? "A" : s.kind + s.s; };\n');
put("main.ts", 'import { value } from "./lib.js";\nimport { show } from "./use.js";\nconsole.log(value(), show());\n');

const session = open();
check((await session.compile()).ok, "the first build");
let settled = 0;
for (let i = 1; i <= edits; i++) {
  // A body, a declaration, an error, a new import, a file that goes away: each is one save.
  const kind = i % 5, name = kind === 1 || kind === 3 ? "lib.ts" : kind === 2 ? "shape.ts" : "use.ts";
  const text = kind === 1 ? lib(i) : kind === 2 ? shape(i) : kind === 3 ? lib(i).replace("?? 0", '?? "none"')
    : kind === 4 ? 'import { make } from "./shape.js";\nimport { value } from "./lib.js";\nexport const show = (): string => make().kind + value();\n'
      : 'import { make } from "./shape.js";\nexport const show = (): string => make().kind;\n';
  const before = kind === 4 ? [{ path: put("lib.ts", lib(i)), kind: "update" as const }] : [];
  const out = await session.compile({ changes: [...before, { path: put(name, text), kind: "update" }] });
  check(out.ok === (kind !== 3), `edit ${i}: ${out.ok ? "no error" : JSON.stringify(out.diagnostics)}`);
  // The second half is for the memory: a new session would leave garbage of its own in the threads.
  if (i <= 10 || i <= edits / 2 && i % 10 === 0) {
    const fresh = open();
    check(same(out, await fresh.compile()), `edit ${i} differs from a new session`);
    await fresh.dispose();
  }
  if (i === Math.floor(edits / 2)) settled = resident();
  if (i % 20 === 0) console.log(`after ${i} edits: ${resident()} MiB`);
}
// A panic is an error of its module. The module beside it is reported as well, and the next save compiles with new checkers.
const other = put("lib.ts", lib(0).replace("?? 0", '?? "none"'));
q.panicAt(put("use.ts", 'import { make } from "./shape.js";\nexport const show = (): string => make().kind + "!";\n'));
const broken = await session.compile({ changes: [{ path: `${dir}/use.ts`, kind: "update" }, { path: other, kind: "update" }] });
const reported = broken.ok ? [] : broken.diagnostics.map((d) => `${d.file.slice(dir.length + 1)} ${d.code} ${d.message}`);
check(reported.some((d) => /^use\.ts TSS0021 .*use\.ts: panic: a panic for a test \(.*native\.rs:\d+\)$/.test(d)), `the module of the panic: ${reported.join(" | ")}`);
check(reported.some((d) => d.startsWith("lib.ts TS2322 ")), "the module beside it");
const repaired = await session.compile({ changes: [{ path: put("lib.ts", lib(0)), kind: "update" }] }), anew = open();
check(repaired.ok && same(repaired, await anew.compile()), "the save after a panic");
await anew.dispose();
await session.dispose();
check(resident() < settled + 64, `the second half of the edits took ${resident() - settled} MiB`);

interface Snapshot { readonly snapshot: number; readonly projects: readonly { readonly handle: number }[] }
const s = q.open(dir), file = `${dir}/lib.ts`;
const made = JSON.parse(q.request(s, "createSnapshot", JSON.stringify({ createPrograms: [{ rootFiles: [`${root}/packages/std/lib/lib.esnext.d.ts`, file], compilerOptions: { noLib: true, strict: true } }] }))) as Snapshot;
const of = { session: s, snapshot: made.snapshot, project: made.projects[0]!.handle };
const task: TirTask = { kind: "tir", of, program: { id: "", moduleKeys: new Map(), stdRoot: `${root}/packages/std`, macroDecorators: new Set() },
  module: { file, moduleKey: "app:lib.ts" as TirTask["module"]["moduleKey"], role: "user", allowTopLevelAwait: true } };
const first = JSON.stringify(handleTirTask(task).kind);
const c = q.enter(s, of.snapshot, of.project, file, "") as Checker, node = q.sourceFile(s, of.snapshot, of.project, file) as Node;
let caught = "";
try { q.postfixOperand(node); } catch (e) { caught = String(e); }
q.discard(c);
check(/panic/i.test(caught), `a panic is an exception: ${caught}`);
check(JSON.stringify(handleTirTask(task).kind) === first && first === '"tir"', "a module after a panic");
const missing = handleTirTask({ ...task, module: { ...task.module, file: `${dir}/none.ts` } });
check(missing.kind === "tir-error" && missing.message.startsWith("app:lib.ts: "), "an error names its module");
// A thread that still holds a checker keeps the program; giving it back after the release drops it.
const late = q.enter(s, of.snapshot, of.project, file, "") as Checker;
q.request(s, "release", JSON.stringify({ snapshot: of.snapshot }));
check(q.diagnostics(late, false) === 0, "a held checker works after the release");
q.leave(late);
check(handleTirTask(task).kind === "tir-error", "a released snapshot answers no more");
q.close(s);
await pool?.close();
rmSync(dir, { recursive: true, force: true });
console.log(failures === 0 ? `ok: ${edits} edits, ${threads} threads` : `${failures} failures`);
exit(failures === 0 ? 0 : 1);
