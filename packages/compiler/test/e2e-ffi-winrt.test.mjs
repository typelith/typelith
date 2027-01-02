// `winrt` and `wincom` of lith:ffi on Windows: the programs of tests/winrt print what their .expected files have, and the examples of the
// documentation what their comments say. None of them asks a person for anything or shows anything. On other systems these are reported as not
// run; the types of calls, and that a program without `winrt` has nothing of it, are checked everywhere, and that a call says there is no
// Windows Runtime, on Linux. What `lith bindgen winmd --ffi` writes is in bindgen-winmd.test.mjs.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempDisposableSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// @requires-archives
import { buildProgram } from "./support/build-program.mjs";
import { runLith } from "./support/lith.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const WINRT = join(LITH, "tests/winrt");
const WINDOWS = process.platform === "win32", skip = WINDOWS ? false : "NOT RUN: Windows only";
const lines = text => text.replaceAll("\r\n", "\n"), expected = name => lines(readFileSync(join(WINRT, name + ".expected"), "utf8"));

describe("winrt and wincom of lith:ffi", () => {
  let dir;
  before(() => {
    dir = mkdtempDisposableSync(join(LITH, "lith-e2e-winrt-"));
    writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "winrt-test", type: "module" }));
    writeFileSync(join(dir.path, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] } }));
    for (const file of readdirSync(WINRT)) if (file.endsWith(".ts")) copyFileSync(join(WINRT, file), join(dir.path, file));
  });
  after(() => dir?.[Symbol.dispose]());

  const build = (name, ...options) => {
    const exe = join(dir.path, name + options.join("") + (WINDOWS ? ".exe" : ""));
    buildProgram([join(dir.path, name + ".ts"), "-o", exe, ...options], { cwd: dir.path });
    return exe;
  };
  /** What a program prints, and what it says on its error output. */
  const run = exe => {
    const r = spawnSync(exe, [], { encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 0, `${r.error ?? ""} ${r.signal ?? ""}\n${r.stdout}\n${r.stderr}`);
    return { stdout: lines(r.stdout), stderr: lines(r.stderr) };
  };
  const check = async source => {
    writeFileSync(join(dir.path, "types.ts"), source);
    const { output } = await runLith(["check", join(dir.path, "types.ts")], { cwd: dir.path });
    return output;
  };

  for (const name of ["tour", "wincom", "generated"]) for (const mode of name === "tour" ? [[], ["--release"]] : [[]]) it([name, ...mode].join(" "), { skip }, () => {
    const r = run(build(name, ...mode));
    assert.equal(r.stdout, expected(name));
    assert.equal(r.stderr, "");
  });

  it("every type, callers on other threads, and what is released", { skip }, () => {
    const r = run(build("cases"));
    assert.equal(r.stdout, expected("cases"));
    assert.equal(r.stderr, expected("cases.stderr"));
  });

  it("an error that nobody can hear of ends the program", { skip }, () => {
    writeFileSync(join(dir.path, "uncaught.ts"), `import { winrt } from "lith:ffi";
const timer = winrt.find("Windows.System.Threading.ThreadPoolTimer"), elapsed = { delegate: "Windows.System.Threading.TimerElapsedHandler", arguments: ["Windows.System.Threading.ThreadPoolTimer"], timeout: 0 } as const;
timer.staticMethod("CreateTimer", { arguments: [elapsed, "TimeSpan"], return: "Windows.System.Threading.ThreadPoolTimer" })(() => { throw new RangeError("on a timer"); }, 1);
`);
    const r = spawnSync(build("uncaught"), [], { encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /RangeError: on a timer/);
  });

  it("bindgen reads the metadata of this version of Windows", { skip }, async () => {
    const metadata = join(process.env.SystemRoot, "System32/WinMetadata");
    const { code, output } = await runLith(["bindgen", "winmd", ...readdirSync(metadata).filter(f => f.endsWith(".winmd")).map(f => join(metadata, f)), "--ffi", "--roots",
      "Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration.DeviceWatcher,Windows.Storage.Pickers.FileOpenPicker", "--main", "Windows.Storage.Pickers.FileOpenPicker", "-o", dir.path, "--name", "again.gen.ts"]);
    assert.equal(code, 0, output);
    const checked = await runLith(["check", join(dir.path, "again.gen.ts")], { cwd: dir.path });
    assert.equal(checked.code, 0, checked.output);
  });

  for (const title of ["Windows Runtime", "COM"]) it(`the example of the documentation: ${title}`, { skip }, () => {
    const document = lines(readFileSync(join(LITH, "docs/toolchain/ffi-and-bindgen.md"), "utf8"));
    const chapter = document.slice(document.indexOf(`\n## \`lith:ffi\`: ${title}\n`) + 1).split("\n## ")[0];
    const example = [...chapter.matchAll(/^```ts\n([^]*?)^```$/gm)].map(m => m[1]).join("");
    writeFileSync(join(dir.path, "example.ts"), example);
    const said = [...example.matchAll(/console\.log\(.*\); \/\/ (.*)$/gm)].map(m => m[1] + "\n").join("");
    assert.notEqual(said, "");
    assert.equal(run(build("example")).stdout, said);
  });

  it("says where there is no Windows Runtime", { skip: process.platform === "linux" ? false : "requires Linux" }, () => {
    writeFileSync(join(dir.path, "none.ts"), `import { winrt, wincom } from "lith:ffi";
const Uri = winrt.find("Windows.Foundation.Uri"), host = Uri.property("Host", "String"), IUnknown = wincom.find("00000000-0000-0000-c000-000000000046");
for (const action of [() => Uri.constructorMethod({ arguments: ["String"] })("https://a"), () => winrt.box("Int32", 1), () => wincom.create("00021401-0000-0000-c000-000000000046", IUnknown)]) {
  try { action(); } catch (e) { console.log(String(e)); }
}
console.log(Uri.exists, typeof host.get);
`);
    assert.equal(run(build("none")).stdout, "Error: There is no Windows Runtime and no COM on this system: winrt and wincom work on Windows\n".repeat(3) + "false function\n");
  });

  it("the types follow from the signatures", async () => {
    // each marked line is an error, and no other is
    const source = `import { winrt, wincom } from "lith:ffi";
export async function f(uri: winrt.WinrtObject<"Windows.Foundation.Uri">): Promise<void> {
  const C = winrt.find("N.C"), c = C.constructorMethod({ arguments: [] })();
  const n: number = C.staticMethod("M", { arguments: ["Int32", "Int64"], return: "Double" })(1, 2);
  const big: bigint = C.staticProperty("Count", "UInt64").get();
  const map: Map<string, number[]> = C.staticMethod("M", { arguments: ["IMap<String, Boolean>"], return: "IMapView<String, IVectorView<Int32>>" })(new Map([["a", true]]));
  const live: winrt.WinrtObject<"IVector<String>"> = C.property("Items", "IVector<String>").get(c);
  const size: { Width: number; Height: number } = C.staticMethod("M", { arguments: ["Point"], return: "Size" })({ X: 1, Y: 2 });
  await C.method("MAsync", { arguments: ["String"], return: "IAsyncOperationWithProgress<Windows.Foundation.Uri, UInt32>" })(c, "a", { progress(p) { p satisfies number; } }) satisfies winrt.Instance<"Windows.Foundation.Uri">;
  await C.method("M", { arguments: [], return: "Int32?", thread: "pool" })(c) satisfies number | null;
  await C.property("Title", "String", { thread: "main" }).get(c) satisfies string;
  using _s = C.event("Changed", "TypedEventHandler<N.C, Object?>")(c, (sender, args) => { sender satisfies winrt.WinrtObject<"N.C">; args satisfies winrt.WinrtObject | null; });
  C.method("M", { arguments: [{ delegate: "N.D", arguments: ["Guid", "DateTime"], return: "Boolean" }], return: "void" })(c, (id, at) => id === "" && at.getTime() > 0);
  C.method("M", { arguments: ["N.C"], return: "void" })(c, uri); // error
  C.method("M", { arguments: [], return: "void" })(uri); // error
  C.staticMethod("M", { arguments: ["Int32"], return: "void" })("1"); // error
  C.staticMethod("M", { arguments: ["String"], return: "void" })(null); // error
  C.staticMethod("M", { arguments: [], return: "Object?" })().close(); // error
  C.staticMethod("M", { arguments: [{ struct: "N.S", fields: { A: "Int32" } }], return: "void" })({ B: 1 }); // error
  C.staticMethod("M", { arguments: [], return: "IAsyncAction" })() satisfies void; // error
  const Comparable = winrt.find("Windows.Foundation.IStringable");
  using own = Comparable.implement({ ToString: { arguments: [], return: "String", timeout: 10, otherwise: "", call() { return "a"; } } });
  own satisfies winrt.WinrtObject<"Windows.Foundation.IStringable">;
  Comparable.implement({ ToString: { arguments: ["Int32"], return: "String", call(a) { return a; } } }); // error
  const IBase = wincom.find("00000000-0000-0000-0000-000000000001"), IOwn = wincom.find("00000000-0000-0000-0000-000000000002", { extends: IBase });
  const object = wincom.create("00000000-0000-0000-0000-000000000003", IOwn), base = object.as(IBase);
  IBase.method(3, { arguments: ["PCWSTR", { out: "DWORD" }, IOwn.orNull], return: "BSTR" })(object, "a", null, null) satisfies string;
  await wincom.create("00000000-0000-0000-0000-000000000003", IOwn, { thread: "main" }) satisfies typeof object;
  IOwn.method(4, { arguments: [IOwn], return: "void" })(object, null); // error
  IOwn.method(4, { arguments: [], return: "void" })(base); // error
  using _stream = IOwn.implement({ Write: { entry: 4, arguments: [{ in: "UInt8[]", size: 1 }, "ULONG", { out: "ULONG" }], return: "HRESULT", hresult: false, call(bytes, size, count) { count.value = bytes?.length ?? size; return 0; } } });
  IOwn.implement({ Write: { arguments: [], return: "void", call() {} } }); // error
  console.log(n, big, map, live, size);
}
`;
    const output = await check(source);
    const wanted = source.split("\n").flatMap((line, i) => line.endsWith("// error") ? [i + 1] : []);
    assert.deepEqual([...new Set([...output.matchAll(/types\.ts:(\d+):\d+: error/g)].map(m => Number(m[1])))], wanted, output);
    assert.doesNotMatch(output, /No overload|never'/, "an error names the call that was meant");
  });

  it("a program that only calls C functions has nothing of it", () => {
    const sized = program => {
      writeFileSync(join(dir.path, "small.ts"), program);
      const exe = build("small", "--release");
      return { size: statSync(exe).size, has: readFileSync(exe, "latin1").includes("winrt and wincom work on Windows") || readFileSync(exe, "latin1").includes("RoGetMetaDataFile") };
    };
    const c = `import { dlopen } from "lith:ffi";\n` + (WINDOWS ? `console.log(dlopen("kernel32.dll", { GetCurrentProcessId: { arguments: [], return: "uint32" } }).functions.GetCurrentProcessId());\n`
      : `console.log(dlopen(${JSON.stringify(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6")}, { getpid: { arguments: [], return: "int32" } }).functions.getpid());\n`);
    const without = sized(c), used = sized(c + `import { winrt } from "lith:ffi";\nconsole.log(winrt.find("Windows.Foundation.Uri").exists);\n`);
    console.log(`# dlopen only: ${without.size} bytes; with winrt: ${used.size} bytes`);
    assert.equal(without.has, false);
    assert.equal(used.has, true);
  });
});
