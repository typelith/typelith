import { it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

it("B5: native host preserves output bytes and drains them before exit", async () => {
  const hostUrl = new URL("../../host-native/src/cli-host.ts", import.meta.url).href;
  const stubs = new Map([
    ["../../llvm/src/index.ts", "export class Llvm {} export function loadProgramLibrary() {} export function hostNames() {} export function runtimeSymbols() {} export function startProgramWorker() {}"],
    ["lith:fs", "export const readdirSync = () => [], existsSync = () => true, mkdtempSync = () => '', realpathSync = x => x, rmSync = () => {}, watch = () => ({ close() {}, [Symbol.asyncIterator]() { return { next: async () => ({ done: true, value: undefined }) }; } });"],
    ["./host-path.ts", "export const dirname = x => x, join = (...x) => x.join('/'), resolve = x => x;"],
    ["./commands.ts", "export const commandIO = () => ({});"],
    ["./live-work.ts", "export class LiveWork {}"],
    ["./control.ts", "export const controlIO = {};"],
    ["./cache-inputs.ts","export const sha256File = () => ''; export class NativeCacheInputs {} export const nativeDefaultCacheDir = () => '', nativeTreeHash = () => '';"],
    ["./driver-host.ts", "export const createNativeDriverHost = () => ({});"],
    ["./frontend-host.ts", "export const createNativeReadonlyFs = () => ({});"],
    ["./inspector.ts", "export const listenInspector = async () => { throw Error('missing'); };"],
    ["../../compiler/src/fe/checker/client.ts", "export class CheckerClient {}"],
    ["./prefix.ts", "export const locatePrefix = () => ({}), locateLibLlvm = () => '';"],
    ["./worker-pool.ts", "export const createNativeWorkerHost = () => ({}), checkerThreads = () => undefined;"],
    ["lith:process", `export const cwd = () => '/', env = {}, platform = 'linux', tmpdir = () => '/', signalNumber = () => 0, spawn = () => { throw Error('missing'); };
      export const output = [[], []];
      export const stdout = () => new WritableStream({ write(b) { output[0].push(Buffer.from(b)); } });
      export const stderr = () => new WritableStream({ write(b) { output[1].push(Buffer.from(b)); } });`],
  ]);
  const urlOf = source => `data:text/javascript,${encodeURIComponent(source)}`;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === hostUrl && stubs.has(specifier)) {
      return { url: urlOf(stubs.get(specifier)), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const { createNativeCliHost } = await import(hostUrl);
    const { output } = await import(urlOf(stubs.get("lith:process")));
    const host = createNativeCliHost();
    host.stdout("first\n"); host.stdout("尾\0no newline");
    host.stderr("error\n"); host.stderr("尾");
    await host.closeOutput();
    assert.deepEqual(Buffer.concat(output[0]), Buffer.from("first\n尾\0no newline"));
    assert.deepEqual(Buffer.concat(output[1]), Buffer.from("error\n尾"));
  } finally { hooks.deregister(); }
});

it("native discovery returns false on absent paths and reports inaccessible ones", async () => {
  const url = new URL("../../host-native/src/frontend-host.ts", import.meta.url).href;
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL !== url) return next(name, context);
    const source = name === "lith:fs"
      ? "export const existsSync = () => false, readFileSync = () => {}, realpathSync = p => p, statSync = code => { throw Object.assign(Error(code), { code }); };"
      : undefined;
    return source ? { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true } : next(name, context);
  } });
  try {
    const fs = (await import(url)).createNativeReadonlyFs();
    for (const code of ["ENOENT", "ENOTDIR", "ENAMETOOLONG"]) {
      assert.equal(fs.fileExists(code), false);
      assert.equal(fs.directoryExists(code), false);
    }
    assert.throws(() => fs.fileExists("EACCES"), { code: "EACCES" });
    assert.throws(() => fs.directoryExists("EACCES"), { code: "EACCES" });
  } finally { hooks.deregister(); }
});

it("native optional reads make a single read and propagate errors other than ENOENT", async () => {
  const hostUrl = new URL("../../host-native/src/driver-host.ts", import.meta.url).href;
  const fs = `export const calls = [];
    export const existsSync = () => { throw Error("unexpected preflight"); };
    export const appendFile = async () => {}, rename = appendFile, rm = appendFile, writeFile = appendFile, appendFileSync = () => {}, chmodSync = () => {}, statSync = () => {}, lstatSync = () => {}, readdirSync = () => [], linkSync = () => { throw Error("unexpected link"); }, mkdirSync = () => {}, renameSync = () => {}, rmSync = () => {}, writeFileSync = () => {};
    export function readFileSync(path) {
      calls.push(path);
      if (path === "present") return new Uint8Array([42]);
      throw Object.assign(new Error("read failed"), { code: path === "missing" ? "ENOENT" : "EACCES" });
    }`;
  const stubs = new Map([
    ["lith:fs", fs],
    ["./host-path.ts", "export const join = (...parts) => parts.join('/');"],
    ["./cache-inputs.ts", "export const stableFileHash = () => '', ownUid = () => undefined;"],
    ["lith:native:compiler", "export const intlData = () => {};"],
    ["lith:process", "export const arch = '', env = {}, execPath = '', pid = 1, platform = '', spawn = () => {}, spawnSync = () => {}, tmpdir = () => '';"],
  ]);
  const urlOf = source => `data:text/javascript,${encodeURIComponent(source)}`;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === hostUrl && stubs.has(specifier)) {
      return { url: urlOf(stubs.get(specifier)), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const { createNativeDriverHost } = await import(hostUrl);
    const { calls } = await import(urlOf(fs));
    const host = createNativeDriverHost();
    assert.deepEqual(host.readFileIfExists("present"), new Uint8Array([42]));
    assert.equal(host.readFileIfExists("missing"), undefined);
    assert.throws(() => host.readFileIfExists("denied"), { code: "EACCES" });
    assert.deepEqual(calls, ["present", "missing", "denied"]);
  } finally { hooks.deregister(); }
});
