// Native app modules derived from the manifest, through the real checker frontend to emission (without the liblith.a carrying Lapis): a hand-written lith:native:demo manifest line
// → driver/project/app-modules.ts generates and writes the declarations → frontend registration (the project's package name is demo, so visible) → bindNativeApps binds: top-level functions, instance methods,
// static methods (no receiver), opaque handle classes appearing only in method parameters and function returns bound to TYPE_OPAQUE → direct entries in the module unit.
// Linking and running need those entries in a real liblith.a: the end to end test of the Lapis side (lith:native:lapis) is e2e-app-lapis.test.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appModulesOf, writeAppModules } from "../src/driver/project/app-modules.ts";
import { nativeReachability } from "../src/driver/pipeline.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../src/mir/pipeline/dev-pipeline.ts";
import { emitModuleUnit } from "../src/emit/runtime/m5-program-units.ts";
import {
  TYPE_OPAQUE, STD_BUFFER_STATE_SLOT, STD_BUFFER_STATE_TOKEN_SLOT,
  STD_TYPED_ARRAY_BUFFER_SLOT, STD_TYPED_ARRAY_OFFSET_SLOT, STD_TYPED_ARRAY_LENGTH_SLOT,
} from "../src/emit/ir/m5-abi.gen.ts";
import { bindNativeApps } from "../src/emit/runtime/m5-native-app.ts";
import { nativeModuleKey } from "../src/fe/spec/module-keys.ts";
import { fieldStorageRep } from "../src/mir/ir/object-layout.ts";
import { OP_CLASS_NEW, OP_CALL, REP_VALUE, REP_I32, REP_F64 } from "../src/mir/ir/ops.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";
import { checkoutAbi, checkoutRtBindings } from "./support/rt-table.mjs";
import { compileSource } from "./support/front-end.mjs";

const num = { kind: "number", repr: "f64" };
const fn = (sym, name, params, result, extra = {}) => ({ k: "fn", m: "lith:native:demo", rt: 1, abi: "status-out", sym, name, params, result, ...extra });
const method = (isStatic) => ({ class: "Host", static: isStatic, constructor: false });
const ROWS = [
  { k: "class", m: "lith:native:demo", rt: 1, name: "Host", size: 32, align: 8, dataOffset: 16, fields: [] },
  fn("lithapp_demo_create_host", "createHost", [], { kind: "class", name: "Host" }),
  fn("lithapp_demo_make_handle", "makeHandle", [], { kind: "opaque" }),
  fn("lithapp_demo_Host_version", "version", [], { kind: "number", repr: "u32" }, method(true)),
  fn("lithapp_demo_Host_instance_version", "version", [], num, method(false)),
  fn("lithapp_demo_Host_mix", "mix", [{ name: "a", type: num }, { name: "t", type: num }], num, method(true)),
  fn("lithapp_demo_Host_set_vfs", "setVfs", [{ name: "vfs", type: { kind: "opaque" } }], { kind: "void" }, method(false)),
  // R10 / D9: a bytes argument is three Values (std's accessors unwrap it), a synchronous bytes result is wrapped
  fn("lithapp_demo_shared", "shared", [{ name: "data", type: { kind: "shared_bytes" } }], { kind: "shared_bytes" }),
  fn("lithapp_demo_digest", "digest", [{ name: "data", type: { kind: "bytes" } }, { name: "n", type: num }], { kind: "bytes" }),
  // #[lith::fast] entries ("abi": "scalar") take C registers; an instance one the data pointer
  fn("lithapp_demo_Host_bump", "bump", [{ name: "n", type: { kind: "number", repr: "i32" } }, { name: "on", type: { kind: "bool" } }],
    { kind: "number", repr: "u32" }, { ...method(false), abi: "scalar" }),
  fn("lithapp_demo_Host_scale", "scale", [{ name: "x", type: num }], num, { ...method(true), abi: "scalar" }),
  fn("lithapp_demo_Host_touch", "touch", [{ name: "at", type: { kind: "number", repr: "i64" } }], { kind: "void" }, { ...method(false), abi: "scalar" }),
];
const SCALAR = { i32: "i32", u32: "u32", i64: "i64", f64: "f64" };
const scalarOf = (t) => (t.kind === "number" ? SCALAR[t.repr] : t.kind);
/** Manifest line to the backend's NativeAppFn (as readNativeApps in driver/project/prefix.ts). */
const nativeFns = ROWS.filter((r) => r.k === "fn").map((r) => ({
  module: r.m, symbol: r.sym, name: r.name, paramKinds: r.params.map((p) => p.type.kind), resultKind: r.result.kind,
  className: r.class, isStatic: r.static === true, isCtor: r.constructor === true,
  scalar: r.abi === "scalar" ? { params: r.params.map((p) => scalarOf(p.type)), result: scalarOf(r.result) } : undefined,
}));
const nativeClasses = ROWS.filter((r) => r.k === "class").map((r) => ({ module: r.m, name: r.name, dataOffset: r.dataOffset, fields: [] }));

const PROGRAM = [
  'import { Host, createHost, digest, shared, makeHandle } from "lith:native:demo";',
  "const h = createHost();",
  "console.log(shared(new SharedArrayBuffer(16)).byteLength);",
  "console.log(Host.version(), h.version(), Host.mix(1, 0.5));",
  "h.setVfs(makeHandle());",
  "console.log(digest(new Uint8Array(4), 1).byteLength);",
  "console.log(h.bump(3, true), Host.scale(2));",
  "h.touch(7);",
].join("\n");

describe("native app modules derived from the manifest: frontend registration → binding → direct entries", () => {
  it("a nested native return type keeps the shared buffer layout without a user constructor", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-shared-result-"));
    const dir = tmp.path;
    const host = { join, readFileIfExists: p => existsSync(p) ? readFileSync(p) : undefined, mkdirp: (p) => mkdirSync(p, { recursive: true }), writeFileAtomic: (p, d) => writeFileSync(p, d) };
    const row = fn("lithapp_demo_shared", "shared", [], { kind: "array", value: { kind: "shared_bytes" } });
    const apps = writeAppModules(host, dir, appModulesOf([row]));
    const fe = await compileSource('import { shared } from "lith:native:demo"; shared();',
      { stdClosure: true }, {}, undefined, ["esnext", "lith.web"], apps);
    assert.ok(fe.program.reachableDefs.has(fe.std.index.lib.get("SharedArrayBuffer").def));
    assert.ok(fe.program.reachableDefs.has(fe.std.index.lang.get("BufferState").def));
  });

  it("roots a static stream wrapper only when its native binding is reachable", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-app-factory-"));
    const dir = tmp.path;
    const host = { join, readFileIfExists: p => existsSync(p) ? readFileSync(p) : undefined, mkdirp: (p) => mkdirSync(p, { recursive: true }), writeFileAtomic: (p, d) => writeFileSync(p, d) };
    const row = fn("lithapp_demo_open", "open", [], { kind: "reader" });
    const apps = writeAppModules(host, dir, appModulesOf([row]));
    const bindings = [{ module: row.m, symbol: row.sym, name: row.name, paramKinds: [], resultKind: row.result.kind,
      className: undefined, isStatic: false, isCtor: false }];
    const options = { stdClosure: true, nativeReachability: nativeReachability(bindings) };
    const compile = (source) => compileSource(`import { open } from "lith:native:demo"; ${source}`, options, {}, undefined, ["esnext", "lith.web"], apps);
    const unused = await compile("function unused() { return open(); }");
    const live = await compile("open();");
    const factory = live.std.index.lang.get("nativeReader");
    assert.ok(factory);
    assert.equal(unused.program.reachableDefs.has(factory.def), false);
    assert.equal(live.program.reachableDefs.has(factory.def), true);
    const module = live.program.initOrder.indexOf(live.program.decls.resolveAndGet(factory.def).moduleKey);
    assert.ok(module >= 0 && module < live.program.initOrder.indexOf(live.program.entryModules[0]));
  });

  it("lith:native:demo: static methods have no receiver, opaque handle classes are found from method parameters / function returns and bound to TYPE_OPAQUE", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-app-demo-"));
    const dir = tmp.path;
    const host = { join, readFileIfExists: p => existsSync(p) ? readFileSync(p) : undefined, mkdirp: (p) => mkdirSync(p, { recursive: true }), writeFileAtomic: (p, d) => writeFileSync(p, d) };
    const apps = writeAppModules(host, dir, appModulesOf(ROWS));
    const options = { stdClosure: true, nativeReachability: nativeReachability(nativeFns) };
    const unused = await compileSource(PROGRAM.replace("console.log(digest(new Uint8Array(4), 1).byteLength);", "function unused() { return digest(new Uint8Array(4), 1); }"), options, {}, undefined, ["esnext", "lith.web"], apps);
    // RecordOut declares nativeArrayBuffer in buffer.ts. Only a live record projection may retain it.
    assert.equal(unused.program.reachableDefs.has(unused.std.index.lang.get("nativeArrayBuffer").def), false);
    const fe = await compileSource(PROGRAM, options, {}, undefined, ["esnext", "lith.web"], apps);
    assert.equal(fe.program.reachableDefs.has(fe.std.index.lang.get("nativeArrayBuffer").def), false);
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    // Physical ABI of lithrt_bytes_window, including the ext slot at ordinal zero.
    const classes = view.allClasses();
    const fields = (name) => classes.find((c) => c.name === name).fields;
    for (const name of ["ArrayBuffer", "SharedArrayBuffer"]) {
      const [state] = fields(name);
      assert.deepEqual([state.name.replace(/^#/, ""), state.slot, state.hidden, fieldStorageRep(view, state)],
        ["state", STD_BUFFER_STATE_SLOT, true, REP_VALUE]);
    }
    const [token] = fields("BufferState");
    assert.deepEqual([token.name, token.slot, fieldStorageRep(view, token)], ["token", STD_BUFFER_STATE_TOKEN_SLOT, REP_VALUE]);
    const checkWindow = (layout) => assert.deepEqual(
      layout.map((f) => [f.name.replace(/^#/, ""), f.slot, fieldStorageRep(view, f)]),
      [["buffer", STD_TYPED_ARRAY_BUFFER_SLOT, REP_VALUE], ["offset", STD_TYPED_ARRAY_OFFSET_SLOT, REP_I32],
        ["length", STD_TYPED_ARRAY_LENGTH_SLOT, REP_I32]]);
    const window = fields("__TypedArray").slice(0, 3);
    checkWindow(window);
    assert.deepEqual(fields("TypedArrayState").map(f => [f.name, f.slot, fieldStorageRep(view, f)]),
      [["buffer", 1, REP_VALUE], ["start", 3, REP_F64], ["count", 4, REP_F64], ["kind", 5, REP_F64], ["token", 2, REP_VALUE]]);
    assert.equal(fields("__TypedArray")[3].slot, 2);
    // An adjacent slot of the same representation must still fail the contract.
    assert.throws(() => checkWindow([window[0], { ...window[1], slot: window[2].slot }, window[2]]),
      { code: "ERR_ASSERTION" });
    const mk = nativeModuleKey("lith:native:demo");
    const native = bindNativeApps(view, nativeFns, nativeClasses, nativeModuleKey);
    const bound = new Map([...native.entries].map(([def, t]) => [t.symbol, def]));
    for (const s of ["lithapp_demo_create_host", "lithapp_demo_make_handle", "lithapp_demo_Host_version", "lithapp_demo_Host_mix", "lithapp_demo_Host_set_vfs"]) {
      assert.ok(bound.has(s), `${s} is not bound`);
      assert.equal(view.decl(bound.get(s))?.moduleKey, mk);
    }
    assert.equal(bound.get("lithapp_demo_Host_version"), mk + "#Host.@static.version");
    assert.equal(bound.get("lithapp_demo_Host_instance_version"), mk + "#Host.version");
    const opaque = view.allClasses().find((c) => c.moduleKey === mk && c.name === "Opaque");
    assert.ok(opaque, "the generated declarations have an Opaque class");
    assert.equal(native.classes.get(view.canonical(opaque.defKey))?.builtinTypeId, TYPE_OPAQUE);

    const ll = emitModuleUnit(view, { moduleKey: mk }, [], checkoutRtBindings(), native).llText;
    const arm = emitModuleUnit(view, { moduleKey: mk }, [], loadAbiManifest(checkoutAbi, 32), native).llText;
    assert.match(arm.split("\n").find(l => l.includes("%args = alloca [4 x")), /\[4 x i32\], align 4/);
    assert.match(arm, /load i32, ptr %out, align 4/);
    assert.match(arm, /call i32 @"?lithrt_isolate_exception"?\(/);
    assert.match(arm, /insertvalue \{ float, i1 \} zeroinitializer, float %/);
    // static method: the arguments are only the manifest parameters (version 0, mix 2); instance method args[0] is the receiver (setVfs 1 + 1)
    assert.match(ll, /call i32 @"?lithapp_demo_Host_version"?\(ptr %iso, ptr null, i32 0, ptr %out\)/);
    assert.match(ll, /call i32 @"?lithapp_demo_Host_mix"?\(ptr %iso, ptr %args, i32 2, ptr %out\)/);
    assert.match(ll, /call i32 @"?lithapp_demo_Host_set_vfs"?\(ptr %iso, ptr %args, i32 2, ptr %out\)/);
    // the bytes argument: three Values (Bytes, byte offset, length) extracted by one runtime call, then the number
    assert.match(ll, /alloca \[4 x i64\]/);
    assert.match(ll, /call i32 @"?lithapp_demo_digest"?\(ptr %iso, ptr %args, i32 4, ptr %out\)/);
    assert.equal((ll.match(/call zeroext i1 @"?lithrt_bytes_window"?\(/g) ?? []).length, 1);
    for (const lang of ["nativeBytes", "nativeByteOffset", "nativeLength"]) assert.equal(view.langItem(lang), undefined);
    // scalar entries: no Value, no argument array, no out slot; the receiver is its data area (dataOffset 16)
    const stub = (symbol) => ll.split(/\n(?=define )/).find((b) => b.startsWith("define ") && new RegExp(`call [^\\n]*@"?${symbol}"?\\(`).test(b)) ?? ll;
    const shared = stub("lithapp_demo_shared");
    assert.match(shared, /call i32 @"?lithapp_demo_shared"?\(ptr %iso, ptr %args, i32 1, ptr %out\)/);
    assert.doesNotMatch(shared, /lithrt_bytes_window/);
    assert.ok(fe.program.reachableDefs.has(fe.std.index.lib.get("SharedArrayBuffer").def));
    assert.ok(fe.program.reachableDefs.has(fe.std.index.lang.get("BufferState").def));
    const bump = stub("lithapp_demo_Host_bump");
    assert.match(bump, /getelementptr inbounds i8, ptr %a0, i64 16/);
    assert.match(bump, /call i32 @"?llvm\.fptosi\.sat\.i32\.f64"?\(double %a1\)/);
    assert.match(bump, /call i32 @"?lithapp_demo_Host_bump"?\(ptr nonnull %failed, ptr nonnull %\w+, i32 %\w+, i1 zeroext %a2\)/);
    assert.match(bump, /uitofp i32 %\w+ to double/);
    assert.doesNotMatch(bump, /alloca \[|%args|%out|lithrt_bytes/);
    // the failure flag: checked after the call, the cold path reads the pending exception
    assert.match(bump, /load i8, ptr %failed/);
    const scale = stub("lithapp_demo_Host_scale");
    assert.match(scale, /call double @"?lithapp_demo_Host_scale"?\(ptr nonnull %failed, double %a0\)/);
    assert.match(scale, /insertvalue \{ double, i1 \} zeroinitializer, double %\w+, 0/);
    assert.doesNotMatch(scale, /fcmp uno|bitcast double/);
    assert.doesNotMatch(scale, /alloca \[|%args|getelementptr/);
    assert.match(stub("lithapp_demo_Host_touch"), /call void @"?lithapp_demo_Host_touch"?\(ptr nonnull %failed, ptr nonnull %\w+, i64 %\w+\)/);
    assert.match(ll, /declare i32 @"?lithapp_demo_Host_bump"?\(ptr, ptr, i32, i1 zeroext\)/);
  });

  // EMIT-NATIVE-1: a manifest row with `"constructor": true` is a static entry that allocates and returns the object; `new Host(…)` calls it
  it("lith:native:demo: the constructor entry of a native class binds as a static entry and new Host(…) calls it directly (no class.new / call.ctor)", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-app-ctor-"));
    const dir = tmp.path;
    const host = { join, readFileIfExists: p => existsSync(p) ? readFileSync(p) : undefined, mkdirp: (p) => mkdirSync(p, { recursive: true }), writeFileAtomic: (p, d) => writeFileSync(p, d) };
    const ctor = fn("lithapp_demo_Host_new", "new", [{ name: "start", type: num }, { name: "tag", type: { kind: "string" } }], { kind: "class", name: "Host" },
      { class: "Host", static: true, constructor: true });
    const rows = [...ROWS, ctor];
    const fns = rows.filter((r) => r.k === "fn").map((r) => ({
      module: r.m, symbol: r.sym, name: r.name, paramKinds: r.params.map((p) => p.type.kind), resultKind: r.result.kind,
      className: r.class, isStatic: r.static === true, isCtor: r.constructor === true,
      scalar: r.abi === "scalar" ? { params: r.params.map((p) => scalarOf(p.type)), result: scalarOf(r.result) } : undefined,
    }));
    const apps = writeAppModules(host, dir, appModulesOf(rows));
    const source = 'import { Host } from "lith:native:demo";\nconst h = new Host(3, "x");\nconsole.log(h.version());';
    const fe = await compileSource(source, { stdClosure: true, nativeReachability: nativeReachability(fns) }, {}, undefined, ["esnext", "lith.web"], apps);
    const view = programViewOf(fe.program, fe.std?.index.lang, fe.hirModules);
    const native = bindNativeApps(view, fns, nativeClasses, nativeModuleKey);
    const mk = nativeModuleKey("lith:native:demo");
    const bound = new Map([...native.entries].map(([def, t]) => [t.symbol, def]));
    assert.ok(bound.has("lithapp_demo_Host_new"), "the constructor entry is not bound");
    assert.equal(bound.get("lithapp_demo_Host_new"), mk + "#Host.constructor");
    // No pseudo static member reaches the class table (JS reflection of a native class must not show compiler names)
    const hostClsInfo = view.classInfo(view.canonical(mk + "#Host"));
    assert.ok(hostClsInfo !== undefined, "Host is not in the class table");
    assert.equal(view.staticMembers(hostClsInfo.defKey).some((m) => m.name.startsWith("__lith")), false, "static members of the native class leak the compiler's reserved names");
    assert.ok(hostClsInfo.ctorDefKey?.endsWith("Host.constructor"), "the native class constructor should be an ambient DECL_CTOR");
    const user = fe.program.entryModules[0];
    const mir1 = lowerModuleMir1(fe.hirModules.get(user), view);
    const calls = [];
    for (const { body } of mir1.funcs) for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) === OP_CLASS_NEW) assert.notEqual(view.canonical(mir1.def(body.a(i))), hostClsInfo.defKey);
      if (body.op(i) === OP_CALL && mir1.def(body.a(i)) === hostClsInfo.ctorDefKey) {
        assert.ok(body.result(i) >= 0);
        calls.push(body.listOperands(i).length);
      }
    }
    assert.deepEqual(calls, [2]);
    const instances = instantiateModuleDev(view, mir1);
    const ll = emitModuleUnit(view, mir1, instances, checkoutRtBindings(), native, {}).llText;
    // the user module calls the entry's direct function with the two arguments and never allocates the instance itself
    assert.match(ll, /call ptr @"?lithfn_[0-9a-f]+"?\(ptr %iso, double [^,]+, ptr [^)]+\)/);
    assert.doesNotMatch(ll, /lithrt_slot_new/);
    const appLl = emitModuleUnit(view, { moduleKey: mk }, [], checkoutRtBindings(), native).llText;
    assert.match(appLl, /call i32 @"?lithapp_demo_Host_new"?\(ptr %iso, ptr %args, i32 2, ptr %out\)/);
  });
});
