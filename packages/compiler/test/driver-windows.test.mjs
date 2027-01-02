// What the driver does for x86_64-pc-windows-msvc, checked on every host (the real Windows run is tests/windows/*).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { defaultCacheRoot } from "../src/driver/project/host-support.ts";
import { forDev, link, linkArgs, libraryExports } from "../src/driver/toolchain/link.ts";
import { cpuBaseline, linkRows, manifestLinkFlags, resolveToolchain, rustTriple } from "../src/driver/project/prefix.ts";
import { targetDescription } from "../src/driver/toolchain/toolchain.ts";
import { intlDataDefs } from "../src/emit/runtime/m5-native-app.ts";
import { removeLoaded } from "../src/driver/toolchain/program-library.ts";
import { macroInputPath } from "../src/fe/macro-input.ts";

const enc = (s) => new TextEncoder().encode(s);

test("the Windows triple, CPU baseline and archive flags agree", () => {
  assert.equal(rustTriple("win32", "x64"), "x86_64-pc-windows-msvc");
  assert.throws(() => rustTriple("win32", "arm64"), /no lith target/);
  assert.equal(cpuBaseline("win32", "x64"), "x86-64-v3");
  const host = { platform: "win32", arch: "x64", env: () => undefined, exists: () => true, join: (...s) => s.join("\\") };
  const tc = resolveToolchain(host, "x86_64-pc-windows-msvc", { liblith: "lith.lib", allocator: "alloc.o", linker: "clang.exe" });
  assert.equal(tc.cpu, "x86-64-v3");
  const config = readFileSync(new URL("../../../crates/lith-prebuild/liblith.toml", import.meta.url), "utf8");
  const flags = config.match(/\[target\.x86_64-pc-windows-msvc\]\n([^\n]+)/)[1];
  assert.equal(flags.match(/target-cpu=([^"]+)/)[1], tc.cpu);
  assert.match(flags, /embed-bitcode=yes/);
});

test("the Windows link: lld through clang, the dynamic CRT, COMDAT garbage collection and std's import libraries", () => {
  const tc = { platform: "win32", linker: "clang.exe", allocator: "alloc.o", liblith: "lith.lib", systemLibs: targetDescription("x86_64-pc-windows-msvc").systemLibs };
  const args = linkArgs(tc, ["a.o", "b.o"], "out.exe", [], "win32");
  assert.deepEqual(args.slice(0, 3), ["-fuse-ld=lld", "-fms-runtime-lib=dll", "-Wl,/opt:ref"]);
  assert.deepEqual(args.slice(3, 8), ["a.o", "b.o", "alloc.o", "lith.lib", "-o"].slice(0, 5));
  for (const lib of ["-lkernel32", "-lntdll", "-luserenv", "-lws2_32", "-lbcrypt", "-ladvapi32", "-ldbghelp"]) assert.ok(args.includes(lib), lib);
  assert.ok(!args.some((a) => a.includes("gc-sections") || a === "-lpthread"));
  assert.deepEqual(manifestLinkFlags([{ os: "windows", lib: "user32" }, { os: "linux", lib: "dl" }], "win32"), ["-luser32"]);
  assert.deepEqual(libraryExports([{ os: "windows", export: "lith_win_entry" }], "win32"), ["lith_ts_main", "lith_win_entry"]);
  const intl = intlDataDefs({ path: "C:\\tmp\\intl.bin", size: 16 }, "x86_64-pc-windows-msvc").join("\n");
  assert.match(intl, /\.pushsection \.rdata,\\22dr\\22/);
  assert.match(intl, /\.incbin \\22C:\/tmp\/intl\.bin\\22/);
  assert.equal(macroInputPath("C:\\@app\\lith.theme.ts"), "@app/lith.theme.ts");
  assert.equal(macroInputPath("\\@app\\sub\\file.json"), "@app/sub/file.json");
  assert.throws(() => macroInputPath("C:\\Windows\\win.ini"), /outside @app/);
  assert.equal(
    defaultCacheRoot({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32", (p) => p, (...p) => p.join("\\")),
    "C:\\Users\\u\\AppData\\Local\\lith\\cache",
  );
});

test("comdatSections gives COFF per-symbol sections (what ELF function sections give --gc-sections)", () => {
  const llvm = openLlvm();
  const spec = { triple: "x86_64-pc-windows-msvc", cpu: "x86-64-v3", features: "", level: 1 };
  const machine = llvm.targetMachine(spec);
  const text = `
    @tbl = hidden constant [2 x ptr] [ptr @a, ptr @b]
    @str = private unnamed_addr constant [3 x i8] c"hi\\00"
    @arr = appending global [1 x ptr] [ptr @a], section "llvm.metadata"
    define hidden i32 @a(i32 %x) { %r = add i32 %x, 1 ret i32 %r }
    define internal i32 @b(i32 %x) { %r = mul i32 %x, 3 ret i32 %r }
    define hidden i32 @c(i32 %x) { %r = call i32 @a(i32 %x) ret i32 %r }`;
  const sections = (comdat) => {
    const m = llvm.parse(enc(text), "u");
    try {
      m.setTarget(machine);
      if (comdat) m.comdatSections();
      m.verify();
      const object = m.emitObject(machine);
      return new DataView(object.buffer, object.byteOffset).getUint16(2, true); // IMAGE_FILE_HEADER.NumberOfSections
    } finally { m.dispose(); }
  };
  try {
    const plain = sections(false);
    const split = sections(true);
    // a, b, c and the tables each get their own section instead of sharing .text / .rdata
    assert.ok(split >= plain + 4, `${plain} sections without, ${split} with`);
  } finally { machine.dispose(); llvm.close(); }
});

test("the objects of a large program reach the linker through a response file, not the command line Windows would cut", async () => {
  const tc = { platform: "win32", linker: "clang.exe", allocator: "alloc.o", liblith: "lith.lib", systemLibs: [] };
  const objects = Array.from({ length: 600 }, (_, i) => `C:\\Users\\a b\\cache\\objects\\${String(i).padStart(64, "0")}.o`);
  const files = new Map(), runs = [];
  const host = {
    platform: "win32", writeFile: (path, text) => files.set(path, text), cacheFs: { remove: () => {} },
    runTool: async (cmd, args) => { runs.push(args); return { status: 0, stdout: "", stderr: "" }; },
  };
  await link(host, tc, objects, "out.exe", []);
  assert.ok(runs[0].join(" ").length < 32767, "command line of " + runs[0].join(" ").length + " characters");
  assert.deepEqual(runs[0], ["--rsp-quoting=posix", "@out.exe.rsp"]);
  const read = files.get("out.exe.rsp").split("\n").map(line => line.slice(1, -1).replace(/\\(.)/g, "$1"));
  assert.deepEqual(read, linkArgs(tc, objects, "out.exe", [], "win32"));
});

test("a release program with windows of its own is a GUI program; a dev build and a library are not", () => {
  const tc = { platform: "win32", linker: "clang.exe", allocator: "alloc.o", liblith: "lith.lib", systemLibs: [] };
  const links = linkRows([{ k: "link", os: "windows", subsystem: "windows" }, { k: "link", os: "windows", lib: "user32" }]);
  const gui = (rows, form) => linkArgs(tc, ["a.o"], "out.exe", rows, "win32", form).some((a) => a.includes("/subsystem:windows"));
  assert.ok(gui(links));
  assert.ok(!gui(forDev(links)) && !gui(links, "library") && !gui(links.slice(1)));
  assert.ok(linkArgs(tc, ["a.o"], "out.exe", forDev(links), "win32").includes("-luser32"));
});

test("a macro program keeps its directory until it is closed on Windows, which does not remove a file that is loaded", () => {
  for (const [platform, before] of [["win32", []], ["linux", ["dir"]]]) {
    const done = [], program = removeLoaded({ platform, removeDir: dir => done.push(dir) }, { entries: {}, close: () => done.push("closed") }, "dir");
    assert.deepEqual(done, before);
    program.close();
    assert.deepEqual(done, platform === "win32" ? ["closed", "dir"] : ["dir", "closed"]);
  }
});
