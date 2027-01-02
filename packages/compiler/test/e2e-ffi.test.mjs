// The same program rejected without lith.ffi must run with the explicit capability.
// Reuse the Node 26.12.1 golden and source; missing build prerequisites must fail this test.
// The static C calls (definitions compiled to direct `call ccc`), the native-only cases (fixture ffi-static:
// more than 8 mixed arguments, variadics, callbacks, close from a callback, zero-copy views), LITH-FFI-001 and the
// declarations a plain tsc consumer type-checks against. C function pointers (fromPointer, fixture
// ffi-static/fnptr.ts: a returned pointer, a COM-shaped vtable, a callback through a slot, a variadic by address).
import { after, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { platform } from "node:process";
import { fileURLToPath } from "node:url";

// @requires-archives
import { runCli } from "../src/driver/cli.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const FIXTURE = join(LITH, "tests/trace/own/lith-ffi-libc");

const STATIC = join(LITH, "tests/ffi-static");
const LIBS = ["esnext", "lith.web", "lith", "lith.ffi"];

// The helper C library lives here; the compile cache is the shared one.
const WORK = mkdtempSync(join(tmpdir(), "lith-e2e-ffi-abi-"));
after(() => rmSync(WORK, { recursive: true, force: true }));

let abi;
/** The helper C library, compiled once. */
function abiLibrary() {
  if (abi === undefined) {
    const lib = join(WORK, platform === "darwin" ? "libabi.dylib" : "libabi.so");
    const cc = spawnSync(process.env.CC ?? "cc", [platform === "darwin" ? "-dynamiclib" : "-shared", "-fPIC", "-O1", "-o", lib, join(STATIC, "abi.c")], { encoding: "utf8" });
    assert.equal(cc.status, 0, `cc: ${cc.error ?? ""}${cc.stderr}`);
    abi = lib;
  }
  return abi;
}

/** Builds `main` (a file name in `root`) with the public lith:ffi capability; returns the executable. */
async function build(root, mode, main = "main.ts", lib = LIBS) {
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "ffi-test", type: "module" }));
  const project = join(root, "tsconfig.json");
  writeFileSync(project, JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib, moduleDetection: "force" }, files: [main],
  }));
  const exe = join(root, "ffi");
  const { code, output } = await runLith(["build", "--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);
  return { code, exe, messages: output };
}

// What the native-only fixture prints (C semantics of the helper library and libc; no Node reference, FfiCallback and
// variadics are Lith's).
const STATIC_EXPECTED = `mix 14 args -> 9007203254741182
neg8 -> -128
wrap16 -> 0
apply -> 96
apply pointer -> 36
apply64 -> 14n
apply arity throws TypeError: Invalid argument count: expected 2, got 1
apply not a callback throws TypeError: Argument 0 must be an FfiCallback or a non-negative pointer bigint
snprintf -> 51 -42|3.142|mid|-9007199254740993|7|2.5|8|0.25|9|-1.5
qsort -> -7,-1,0,3,5,9
qsort throwing comparator throws RangeError: comparator failed
comparator ran once -> 1
bad callback result throws TypeError: FfiCallback return value must be an int32
view writes through -> Abc
copy is a snapshot -> bABc
view of null throws TypeError: toBuffer: the pointer is null
pool throws RangeError: FfiCallback static slot pool exhausted for signature
pool size -> 16
pool after close throws RangeError: FfiCallback static slot pool exhausted for signature
call during close throws Error: Library is closed
qsort closing -> 1,2,3
after close throws Error: Library is closed
close again throws Error: Library is closed
`;

const FNPTR_EXPECTED = `scaler -> -42
AddRef -> 2
add -> 42
add again -> 22
visit with a callback -> 2454n
visit arity throws TypeError: Invalid argument count: expected 3, got 2
add bad argument throws TypeError: Argument 1 must be an int32
Release -> 1
Release last -> 0
snprintf by address -> 8
snprintf wrote -> -12|2.50
null pointer throws TypeError: fromPointer: the function pointer must be a non-null pointer bigint
not a pointer throws TypeError: fromPointer: the function pointer must be a non-null pointer bigint
`;

const SCALARS_EXPECTED = `char -128 argument, result, variadic, callback, callback parameter: true true true true true
char -1 argument, result, variadic, callback, callback parameter: true true true true true
char 0 argument, result, variadic, callback, callback parameter: true true true true true
char 65 argument, result, variadic, callback, callback parameter: true true true true true
char 127 argument, result, variadic, callback, callback parameter: true true true true true
char 128 argument, result, variadic, callback, callback parameter: true true true true true
char 255 argument, result, variadic, callback, callback parameter: true true true true true
callback parameter with -128 in its register: -128 128 -128 65408 char: true
callback parameter with 200 in its register: -56 200 200 200 char: true
callback parameter with 65535 in its register: -1 255 -1 65535 char: true
callback parameter with -65537 in its register: -1 255 -1 65535 char: true
callback parameter with 305419896 in its register: 120 120 22136 22136 char: true
callback parameter with 1515880832 in its register: -128 128 -32384 33152 char: true
bool callback parameter: 0 1 0 1 0 1
char out of range throws TypeError: Argument 1 must be a char
variadic float 16777217 rounds to f32: true
variadic float 0.1 rounds to f32: true
variadic float 1e+300 rounds to f32: true
variadic float -0 rounds to f32: true
variadic float NaN rounds to f32: true
variadic narrow: int8 -> -128
variadic narrow: uint8 -> 255
variadic narrow: int16 -> -32768
variadic narrow: uint16 -> 65535
int64 argument string throws TypeError: Argument 0 must be an int64
int64 argument boolean throws TypeError: Argument 0 must be an int64
int64 argument object throws TypeError: Argument 0 must be an int64
int64 argument undefined throws TypeError: Argument 0 must be an int64
int64 argument number throws TypeError: Argument 0 must be an int64
int64 argument object throws TypeError: Argument 0 must be an int64
int64 argument bigint throws TypeError: Argument 0 must be an int64
int64 argument number -> -7n
int64 callback result string throws TypeError
pointer callback result string throws TypeError
int64 callback result boolean throws TypeError
pointer callback result boolean throws TypeError
int64 callback result number throws TypeError
pointer callback result number throws TypeError
int64 callback result bigint throws TypeError
pointer callback result bigint throws TypeError
int64 after the failures -> 9n
callback int8: true true true true
callback uint8: true true true true
callback int16: true true true true
callback uint16: true true true true
callback int32: true true true true true true true true
callback uint32: true true true true true true
callback int64: true true true true
callback uint64: true true true
callback float: true true true true true true
callback double: true true true true true true
callback pointer: true true true
`;

for (const mode of ["dev", "release"]) {
  it(`${mode}: C function pointers through the static call ccc (fromPointer, vtable slots)`, async () => {
    using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-fnptr-"));
    const root = tmp.path;
    const lib = abiLibrary();
    copyFileSync(join(STATIC, "fnptr.ts"), join(root, "main.ts"));
    const { code, exe, messages } = await build(root, mode);
    assert.equal(code, 0, messages);
    const run = spawnSync(exe, [lib], { encoding: "utf8", timeout: 10000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout, FNPTR_EXPECTED);
  });
}

for (const mode of ["dev", "release"]) {
  it(`${mode}: static calls, variadics, callbacks, close during a call, zero-copy views`, async () => {
    using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-static-"));
    const root = tmp.path;
    const lib = abiLibrary();
    copyFileSync(join(STATIC, "main.ts"), join(root, "main.ts"));
    const { code, exe, messages } = await build(root, mode);
    assert.equal(code, 0, messages);
    const run = spawnSync(exe, [lib], { encoding: "utf8", timeout: 10000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout, STATIC_EXPECTED);
  });
}

for (const mode of ["dev", "release"]) {
  it(`C scalar conversions ${mode}: char, variadic promotion and 64-bit failures (ffi-static/scalars.ts)`, async () => {
    using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-scalars-"));
    const root = tmp.path;
    const lib = abiLibrary();
    copyFileSync(join(STATIC, "scalars.ts"), join(root, "main.ts"));
    const { code, exe, messages } = await build(root, mode);
    assert.equal(code, 0, messages);
    const run = spawnSync(exe, [lib], { encoding: "utf8", timeout: 10000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout, SCALARS_EXPECTED);
  });
}

it("compile errors for tables only known at run time, empty structs, escapes and invalid addon types", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-reject-"));
  const root = tmp.path;
  const cases = {
    "widened.ts": 'import { dlopen } from "lith:ffi";\nimport type { FfiDefinition } from "lith:ffi";\nconst f: FfiDefinition = { arguments: ["int32"], return: "int32" };\ndlopen("x", { f });\n',
    "dynamic.ts": 'import { dlopen } from "lith:ffi";\nimport type { FfiDefinition } from "lith:ffi";\nconst defs: { [k: string]: FfiDefinition } = {};\ndlopen("x", defs);\n',
    "vector.ts": 'import { dlopen } from "lith:ffi";\ndlopen("x", { f: { arguments: [], return: { struct: [{ vector: ["float", "int32"] }] } } });\n',
    "empty-struct.ts": 'import { dlopen } from "lith:ffi";\ndlopen("x", { f: { arguments: [{ struct: [] }], return: "void" } });\n',
    "fixed.ts": 'import { dlopen } from "lith:ffi";\ndlopen("x", { printf: { arguments: ["string"], fixedArgs: 2, return: "int32" } });\n',
    "pointer.ts": 'import { fromPointer } from "lith:ffi";\nimport type { FfiDefinition } from "lith:ffi";\nconst d: FfiDefinition = { arguments: [], return: "void" };\nfromPointer(1n, d);\n',
    "callback.ts": 'import { FfiCallback } from "lith:ffi";\nimport type { FfiCallbackSignature } from "lith:ffi";\nconst d: FfiCallbackSignature = { arguments: [], return: "void" };\nnew FfiCallback(d, () => {});\n',
    "spread.ts": 'import { dlopen } from "lith:ffi";\nconst args = ["x", { f: { arguments: ["int32"], return: "int32" } }] as const;\ndlopen(...args);\n',
  };
  // the checker's LITH-FFI-002: the addon overload needs an explicit, concrete type argument. dlopen read as a value
  // (escape-*) is TSS1097 at the reference (the type is the uninstantiated overload set,
  // FfiFunctions<Defs>, which the TIR cannot write: it used to be the generic TSS8001), through aliases and namespaces too.
  const inChecker = {
    "escape.ts": 'import { dlopen } from "lith:ffi";\nconst open = dlopen;\nconsole.log(typeof open);\n',
    "escape-alias.ts": 'import { dlopen as d } from "lith:ffi";\nconst open = d;\nconsole.log(typeof open);\n',
    "escape-arg.ts": 'import { dlopen } from "lith:ffi";\nfunction run(f: unknown) { console.log(typeof f); }\nrun(dlopen);\n',
    "escape-ns.ts": 'import * as ffi from "lith:ffi";\nconst open = ffi.dlopen;\nconsole.log(typeof open);\n',
    "addon-any.ts": 'import { dlopen } from "lith:ffi"; dlopen<any>("x.node");',
    "addon-number.ts": 'import { dlopen } from "lith:ffi"; dlopen<number>("x.node");',
    "addon-nested.ts": 'import { dlopen } from "lith:ffi"; dlopen<{ hello(): unknown }>("x.node");',
    "addon-type-param.ts": 'import { dlopen } from "lith:ffi"; function open<T>() { return dlopen<T>("x.node"); }',
    "addon-never.ts": 'import { dlopen } from "lith:ffi"; dlopen<never>("x.node");',
    "addon-implicit.ts": 'import { dlopen } from "lith:ffi";\ninterface Addon { hello(): string }\nconst a: Addon = dlopen("x.node");\nconsole.log(a);\n',
    "addon-unknown.ts": 'import { dlopen } from "lith:ffi";\nconsole.log(dlopen<unknown>("x.node"));\n',
  };
  const wrong = [];
  for (const [file, source, code_] of [
    ...Object.entries(cases).map(([f, s]) => [f, s, /LITH-FFI-001/]),
    ...Object.entries(inChecker).map(([f, s]) => [f, s, f.startsWith("addon") ? /LITH-FFI-002/ : /TSS1097/]),
  ]) {
    writeFileSync(join(root, file), source);
    const { code, messages } = await build(root, "dev", file);
    if (code !== 1 || !code_.test(messages)) wrong.push(`${file} (exit ${code}, expected ${code_}): ${messages}`);
  }
  assert.deepEqual(wrong, []);
  // The phase-1 negative case is now a positive compile assertion.
  writeFileSync(join(root, "struct.ts"), 'import { dlopen } from "lith:ffi";\ndlopen("x", { f: { arguments: [{ struct: ["int32"] }], return: "void" } });\n');
  const valid = await build(root, "dev", "struct.ts");
  assert.equal(valid.code, 0, valid.messages);
  // the escape is reported once, at the reference (file:line:col) and is not the generic TSS8001
  writeFileSync(join(root, "escape.ts"), 'import { dlopen } from "lith:ffi";\nconst open = dlopen;\nconsole.log(typeof open);\n');
  const { messages } = await build(root, "dev", "escape.ts");
  assert.doesNotMatch(messages, /TSS8001/, messages);
  assert.match(messages, /escape\.ts:2:14/, messages);
  assert.match(messages, /call it directly/, messages);
  assert.equal(messages.match(/TSS1097/g).length, 1, messages);
});

for (const mode of ["dev", "release"]) {
  it(`public lith:ffi ${mode}: libc/libm output matches Node`, async () => {
    using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-"));
    const root = tmp.path;
    copyFileSync(`${FIXTURE}.ts`, join(root, "main.ts"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "ffi-test", type: "module" }));
    const project = join(root, "tsconfig.json");
    writeFileSync(project, JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"], moduleDetection: "force" }, files: ["main.ts"],
    }));
    const host = createNodeCliHost();
    const messages = [];
    host.stdout = (text) => messages.push(text);
    host.stderr = (text) => messages.push(text);
    const exe = join(root, "ffi");
    const trace = join(root, "extraction.tsv");
    const coreName = "runtime.a";
    let core;
    if (platform === "linux") {
      const run = host.runTool;
      host.runTool = (cmd, args) => {
        if (!args.includes(exe)) return run(cmd, args);
        core = args.find(path => path.endsWith("/" + coreName));
        return run(cmd, [...args, "-Wl,--why-extract=" + trace]);
      };
    }
    assert.equal(await runCli(host, [
      "build", "--project", project, `--${mode}`, "-o", exe, "--jobs", "4",
    ]), 0, messages.join(""));
    if (platform === "linux") {
      assert.ok(core, "expected " + coreName + " shard");
      // A link map alone misses members extracted and later garbage-collected.
      const symbols = spawnSync("llvm-nm", ["-A", "--demangle", "--defined-only", core], { encoding: "utf8", maxBuffer: 32 << 20 });
      assert.equal(symbols.status, 0, symbols.stderr);
      const members = new Set();
      for (const line of symbols.stdout.split("\n")) {
        const match = /:([^:]+): \w+ \w (?:napi_|node_api_|LITH_NAPI_SYM_ANCHOR|lithapp_lith_napi_load|.*lith_core_napi::)/.exec(line);
        if (match) members.add(match[1]);
      }
      assert.ok(members.size, "missing Node-API input members");
      const extracted = readFileSync(trace, "utf8");
      assert.ok(extracted.includes(coreName + "("));
      for (const member of members) assert.ok(!extracted.includes(coreName + "(" + member + ")"), member);
      const dyn = spawnSync("llvm-nm", ["--dynamic", "--defined-only", exe], { encoding: "utf8" });
      assert.equal(dyn.status, 0, dyn.stderr);
      assert.doesNotMatch(dyn.stdout, / (?:napi_|node_api_)/);
    }
    const run = spawnSync(exe, [], { encoding: "utf8", timeout: 10000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout, readFileSync(`${FIXTURE}.expected`, "utf8"));
  });
}

it("an unknown lith: module fails resolution and the lib capability does not grant JIT access", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-visibility-"));
  const root = tmp.path;
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@typelith/llvm", type: "module" }));
  const project = join(root, "tsconfig.json");
  const check = async (source, libs) => {
    writeFileSync(join(root, "main.ts"), source);
    writeFileSync(project, JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { moduleDetection: "force", lib: libs }, files: ["main.ts"],
    }));
    const { code, output } = await runLith(["check", "--project", project]);
    assert.equal(code, 1, output);
    return output;
  };
  const libs = ["esnext", "lith.web", "lith", "lith.ffi"];
  assert.match(await check('import { x } from "lith:llvm";', libs), /Cannot find module 'lith:llvm'/);
  assert.match(await check('import { runtimeSymbols } from "lith:internal:jit";', libs), /TSS1038.*lith:internal:jit/);
  assert.match(await check('import { dlopen } from "lith:ffi";'), /TSS0005.*lith:ffi.*add 'lith\.ffi' to 'lib'/);
  assert.match(await check('import { runtimeSymbols } from "lith:ffi";', libs), /TS2305.*runtimeSymbols/);
});

it("generated editor declarations expose only the public FFI exports", async () => {
  const { generateModulesDts } = await import("../../../tools/codegen/gen-dts.mjs");
  const declarations = await generateModulesDts();
  assert.doesNotMatch(declarations, /lith:internal:jit|runtimeSymbols|startProgramWorker/);
  const body = declarations.match(/declare module "lith:ffi" \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(body);
  const names = [...new Set([...body.matchAll(/^  export (?:class|interface|type|function|namespace) (\w+)/gm)].map(m => m[1]))];
  assert.deepEqual(names.sort(), [
    "DlopenOptions", "DynamicLibrary", "FfiArgs", "FfiCallback", "FfiCallbackArgs", "FfiCallbackDefinition", "FfiCallbackFn",
    "FfiCallbackFnOf", "FfiCallbackParamOf", "FfiCallbackSignature", "FfiDefinition", "FfiFieldType", "FfiFnOf", "FfiFunction", "FfiFunctions",
    "FfiParamOf", "FfiParamType", "FfiPointerInput", "FfiReturnOf", "FfiReturnType", "FfiScalarType", "FfiStructDefinition",
    "FfiStructOf", "dbus", "dlopen", "fromPointer", "jni", "objc", "toBuffer", "toString", "wincom", "winrt",
  ]);
  // dlopen has exactly its two overloads, the Node-API one first
  const overloads = [...body.matchAll(/^  export function dlopen(.*)$/gm)].map(m => m[1]);
  assert.equal(overloads.length, 2, body);
  assert.match(overloads[0], /^<T = never>\(path: string\): T;$/);
  assert.match(overloads[1], /^<const Defs extends/);
});

// gen-dts emits with noCheck: a consumer compiled by a stock tsc --noEmit proves the published declarations type-check
// and type a static table's functions exactly.
it("a tsc --noEmit consumer of the generated lith:ffi declarations", async () => {
  const { generateModulesDts } = await import("../../../tools/codegen/gen-dts.mjs");
  using tmp = mkdtempDisposableSync(join(LITH, "lith-e2e-ffi-dts-"));
  const root = tmp.path;
  const all = await generateModulesDts();
  const block = all.match(/declare module "lith:ffi" \{[\s\S]*?\n\}\n/)?.[0];
  assert.ok(block);
  writeFileSync(join(root, "lith-ffi.d.ts"), block);
  writeFileSync(join(root, "consumer.ts"), [
    'import { dlopen, FfiCallback, fromPointer, toBuffer, toString } from "lith:ffi";',
    'const { lib, functions } = dlopen("libc.so.6", {',
    '  strlen: { arguments: ["string"], return: "uint64" },',
    '  abs: { arguments: ["int32"], return: "int32" },',
    '  free: { arguments: ["pointer"], return: "void" },',
    '  qsort: { arguments: ["buffer", "uint64", "uint64", { callback: { arguments: ["pointer", "pointer"], return: "int32" } }], return: "void" },',
    '  snprintf: { arguments: ["buffer", "uint64", "string", "int32"], fixedArgs: 3, return: "int32" },',
    '});',
    'const n: bigint = functions.strlen("x");',
    'const a: number = functions.abs(-1);',
    'const v: void = functions.free(0n);',
    'const cmp = new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, (x: bigint, y: bigint) => Number(x - y));',
    'functions.qsort(new Int32Array(2), 2n, 4n, cmp);',
    'const w: number = functions.snprintf(new Uint8Array(8), 8n, "%d", 1);',
    '// @ts-expect-error a number is not a pointer-class argument',
    'functions.strlen(5);',
    '// @ts-expect-error too few arguments',
    'functions.abs();',
    'interface Addon { hello(): string }',
    'const addon: Addon = dlopen<Addon>("x.node");',
    'const slot = fromPointer(1n, { arguments: ["pointer", "int32"], return: "uint32" } as const);',
    'const r: number = slot(0n, 3);',
    '// @ts-expect-error a string is not an int32',
    'slot(0n, "3");',
    'const s: string | null = toString(0n);',
    'const b: Uint8Array = toBuffer(0n, 0, false);',
    'lib.close(); cmp.close();',
    'console.log(n, a, v, w, addon, r, s, b);',
    '',
  ].join("\n"));
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, target: "esnext", module: "esnext", moduleResolution: "bundler", lib: ["esnext", "dom"], types: [] },
    files: ["lith-ffi.d.ts", "consumer.ts"],
  }));
  const tsc = spawnSync(process.execPath, [join(LITH, "node_modules/typescript7/bin/tsc"), "-p", join(root, "tsconfig.json")], { encoding: "utf8" });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
});

it("the Node shim of lith:ffi loads a real addon by arity, preserving its exports and exceptions", t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-node-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const addon = join(root, "modern.node");
  const cc = spawnSync(process.env.CC ?? "cc", [
    ...(platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]),
    "-fPIC", "-DADDON_MODERN", "-I", resolve(dirname(process.execPath), "../include/node"),
    "-o", addon, join(LITH, "crates/lith-core/tests/napi-addons/c/addon.c"),
  ], { encoding: "utf8" });
  assert.equal(cc.status, 0, cc.stderr);
  const run = spawnSync(process.execPath, ["--experimental-ffi", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { dlopen } from "./packages/host-node/src/lith/ffi.mjs";
    const addon = dlopen(process.argv[1]);
    assert.equal(dlopen(process.argv[1]), addon);
    assert.equal(dlopen(process.argv[1].replace("modern.node", "./modern.node")), addon);
    assert.equal(addon.version(), Number(process.versions.napi));
    assert.throws(() => addon.fail(), { code: "E_TEST", message: "bad input" });
    assert.equal("close" in addon, false);
  `, addon], { cwd: LITH, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

it("addon loads accept an explicit recursive interface via a renamed import", async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-projection-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  copyFileSync(join(LITH, "tests/trace/own/lith-ffi-addon.ts"), join(root, "main.ts"));
  const { code, exe, messages } = await build(root, "dev");
  assert.equal(code, 0, messages);
  const run = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, readFileSync(join(LITH, "tests/trace/own/lith-ffi-addon.expected"), "utf8"));
});

it("compiled projection closes a cycle and unwraps receiver and argv", async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-identity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "main.ts"), `
    import { __ffiEnvironment, __ffiProject, __ffiShape as row } from "lith:ffi";
    interface Addon { self: Addon; feed(other: Addon, optional?: number): number }
    const raw = {};
    const method = () => {};
    const env = __ffiEnvironment(raw,
      (o: unknown, k: string): unknown => k === "self" ? o : method,
      (fn: unknown, self: unknown, args: unknown[], construct: boolean): unknown =>
        fn === method && self === raw && args[0] === raw && !construct ? args.length : -1,
      (): void => {}, (fn: unknown): unknown => fn,
    );
    const addon = __ffiProject<Addon>(env, [
      row("object", [0, 1], ["self", "feed"], [0, 0]),
      row("function", [2], [], []), row("call", [3, 0, 3], [], [0, 1]), row("number", [], [], []),
    ]);
    console.log(addon.self === addon, addon.feed(addon), addon.feed(addon, undefined));
  `);
  const { code, exe, messages } = await build(root, "dev");
  assert.equal(code, 0, messages);
  const run = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "true 1 2\n");
});

// The shapes real npm addons have (tried with @node-rs/jieba, @napi-rs/canvas, lmdb, sharp, better-sqlite3 by hand,
// in one local C addon so the gate needs no network and no third-party binary.
it("class statics, writable members, extra callback arguments and Node-API 10 match Node", async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-packages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const addon = join(root, "packages.node");
  const cc = spawnSync(process.env.CC ?? "cc", [
    ...(platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]),
    "-fPIC", "-I", resolve(dirname(process.execPath), "../include/node"), "-o", addon, join(STATIC, "packages.c"),
  ], { encoding: "utf8" });
  assert.equal(cc.status, 0, cc.stderr);
  const path = JSON.stringify(addon);
  const calls = `
    const c = new a.Counter(3);
    console.log(c.read(), a.Counter.of(4).read(), a.ns.Tool.make());
    console.log(c.label);
    c.label = "written";
    console.log(c.label);
    a.each((err) => { console.log("called", err); });
    const options = { out: 0 };
    a.fill(options);
    console.log(options.out);
    console.log(a.text().join(), Array.from(a.slice()).join(), a.version());
    try { a.syntax(); } catch (e) { if (e instanceof SyntaxError) console.log("syntax", e.message); }
    console.log(a.shared.x, b.shared.y);
    console.log(a.held().join());
  `;
  const node = spawnSync(process.execPath, ["-e", `const a = require(${path}), b = a;${calls}`], { encoding: "utf8" });
  assert.equal(node.status, 0, node.stderr);
  assert.equal(node.stdout, "3 4 7\nnew\nwritten\ncalled null\n5\next,wide,ext 2,3,4 10\nsyntax unexpected\n1 2\nkept,gone\n");
  // The program is a dependency that declares lith:ffi itself: the app that imports it configures nothing.
  const dependency = join(root, "node_modules/addon-user");
  mkdirSync(dependency, { recursive: true });
  const manifest = { name: "addon-user", type: "module", exports: "./index.ts", lith: { ffi: true } };
  writeFileSync(join(dependency, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(root, "main.ts"), 'import "addon-user";\n');
  writeFileSync(join(dependency, "index.ts"), `
    import { dlopen } from "lith:ffi";
    interface Counter { label: string; read(): number }
    interface Addon {
      Counter: { new (start: number): Counter; of(start: number): Counter };
      ns: { Tool: { make(): number } };
      each(callback: (err: null) => void): void;
      fill(options: { out: number }): void;
      text(): string[]; slice(): Uint8Array; syntax(): void; version(): number; held(): string[];
      shared: { x: number };
    }
    const a = dlopen<Addon>(${path});
    const b = dlopen<{ shared: { y: number } }>(${path});
    ${calls}
  `);
  const { code, exe, messages } = await build(root, "dev", "main.ts", LIBS.filter(lib => lib !== "lith.ffi"));
  assert.equal(code, 0, messages);
  const native = spawnSync(exe, [], { encoding: "utf8", timeout: 10000 });
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.stdout, node.stdout);
});

it("compiled dlopen matches Node for identity, argc, unwrap and exceptions", async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-twin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [addon, properties] = ["projection", "properties"].map(name => {
    const out = join(root, `${name}.node`);
    const cc = spawnSync(process.env.CC ?? "cc", [
      ...(platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]),
      "-fPIC", "-I", resolve(dirname(process.execPath), "../include/node"),
      "-o", out, join(STATIC, `${name}.c`),
    ], { encoding: "utf8" });
    assert.equal(cc.status, 0, cc.stderr);
    return out;
  });
  const calls = `
    console.log(a === b, a.self === a, a.check(), a.check(a), a.check(b.self, undefined));
    try { a.fail(); } catch (error) { console.log(error); }
    console.log(p.report());
  `;
  const path = JSON.stringify(addon);
  const node = spawnSync(process.execPath, ["-e", `const a = require(${path}), b = require(${path}), p = require(${JSON.stringify(properties)});${calls}`], { encoding: "utf8" });
  assert.equal(node.status, 0, node.stderr);
  assert.match(node.stdout, /^true true 0 111 112\n42\nattributes 0: define 0 names 0 set 0 -> 1, delete 0 0 -> 1/);
  writeFileSync(join(root, "main.ts"), `
    import { dlopen } from "lith:ffi";
    interface Addon { self: Addon; check(other?: Addon, optional?: number): number; fail(): void }
    const a = dlopen<Addon>(${path});
    const b = dlopen<Addon>(${JSON.stringify(addon.replace("projection.node", "./projection.node"))});
    const p = dlopen<{ report(): string }>(${JSON.stringify(properties)});
    ${calls}
  `);
  const { code, exe, messages } = await build(root, "dev");
  assert.equal(code, 0, messages);
  const native = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.stdout, node.stdout);
  if (platform === "linux") {
    const so = join(root, "plugin.so");
    const library = await runLith(["build", "--project", join(root, "tsconfig.json"), "--entry", "library", "--jobs", "4", "-o", so]);
    assert.equal(library.code, 0, library.output);
    const symbols = spawnSync("nm", ["-D", "--defined-only", so], { encoding: "utf8" });
    assert.equal(symbols.status, 0, symbols.stderr);
    assert.match(symbols.stdout, /\blith_ts_main$/m);
    assert.equal(symbols.stdout.match(/ (?:napi_|node_api_)/gm)?.length, 156);
    assert.doesNotMatch(symbols.stdout, / lithrt_/);
  }
});

for (const mode of ["dev", "release"]) it("static signatures preserve argument order " + mode, async t => {
  const root = mkdtempSync(join(LITH, "lith-e2e-ffi-order-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "main.ts"), `
    import { fromPointer, FfiCallback } from "lith:ffi";
    function pointer() { console.log("pointer"); return 0n; }
    function definition() { console.log("definition"); return { arguments: [], return: "void" } as const; }
    function callback() { console.log("callback"); return () => {}; }
    try { fromPointer(pointer(), definition()); } catch (e) { console.log(e instanceof TypeError); }
    new FfiCallback(definition(), callback()).close();
  `);
  const { code, exe, messages } = await build(root, mode);
  assert.equal(code, 0, messages);
  const run = spawnSync(exe, [], { encoding: "utf8", timeout: 10000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "pointer\ndefinition\ntrue\ndefinition\ncallback\n");
});

it("a Worker that ends with an addon's promises open keeps none of their memory", { skip: platform !== "linux" && "requires Linux (/proc)" }, async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-deferred-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const addon = join(root, "deferred.node");
  const cc = spawnSync(process.env.CC ?? "cc", ["-shared", "-fPIC", "-I", resolve(dirname(process.execPath), "../include/node"), "-o", addon, join(STATIC, "deferred.c")], { encoding: "utf8" });
  assert.equal(cc.status, 0, cc.stderr);
  const open = `import { dlopen } from "lith:ffi";
    interface Addon { promises(count: number, settle: number): number; twice(): number; rss(): number }
    const a = dlopen<Addon>(${JSON.stringify(addon)});\n`;
  writeFileSync(join(root, "worker.ts"), `${open}import { workerData } from "lith:worker";
    if (a.promises(200000, workerData as number) !== 200000) throw new Error("promises");\n`);
  writeFileSync(join(root, "main.ts"), `${open}import { Worker } from "lith:worker";
    async function workers(settle: number): Promise<number> {
      for (let i = 0; i < 5; i++) await new Promise<void>((resolve, reject) => {
        const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: settle });
        w.on("error", reject);
        w.on("exit", () => { resolve(); });
      });
      return a.rss();
    }
    await workers(1);
    await workers(0);
    // What open promises take is taken once. The allocator may take another 10 MiB of the system at any batch, once; what
    // stays of the promises stays at every batch, so the batch that added least tells.
    const sizes: number[] = [];
    for (let i = 0; i < 4; i++) sizes.push(await workers(0));
    console.log(JSON.stringify([Math.min(...sizes.slice(1).map((size, i) => size - sizes[i]!)), a.twice()]));\n`);
  const { code, exe, messages } = await build(root, "dev");
  assert.equal(code, 0, messages);
  const run = spawnSync(exe, [], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  // Each batch leaves 1,000,000 promises open, about 32 MiB if they stayed; 2 MiB a batch is 2 bytes each.
  // The first batch alone leaves about 10 MiB of freed memory with the allocator, so nothing is compared with settled ones.
  const [grew, twice] = JSON.parse(run.stdout);
  assert.equal(twice, 1, "settling a promise twice answers napi_invalid_arg");
  assert.ok(grew < 2, `MiB added by every five more Workers that leave promises open: ${grew}`);
});

it("Date, DataView and conversions of an addon work as in Node, and its uncaught exception ends the process", async t => {
  const root = mkdtempSync(join(LITH, "lith-ffi-hooks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const addon = join(root, "modern.node");
  const cc = spawnSync(process.env.CC ?? "cc", [
    ...(platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]),
    "-fPIC", "-DADDON_MODERN", "-I", resolve(dirname(process.execPath), "../include/node"),
    "-o", addon, join(LITH, "crates/lith-core/tests/napi-addons/c/addon.c"),
  ], { encoding: "utf8" });
  assert.equal(cc.status, 0, cc.stderr);
  writeFileSync(join(root, "main.ts"), `
    import { dlopen } from "lith:ffi";
    interface Addon { conversions(): string; throwLater(): void }
    const addon = dlopen<Addon>(${JSON.stringify(addon)});
    console.log(addon.conversions());
    addon.throwLater();
  `);
  const { code, exe, messages } = await build(root, "dev");
  assert.equal(code, 0, messages);
  const oracle = spawnSync(process.execPath, ["-e", "const a = require(process.argv[1]); console.log(a.conversions()); a.throwLater()", addon], { encoding: "utf8" });
  const run = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(run.stdout, oracle.stdout, run.stderr);
  assert.deepEqual([run.status, oracle.status], [1, 1], run.stderr);
  assert.match(run.stderr, /from complete/);
});
