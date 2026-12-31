// Archives of native modules without the runtime (src/driver/toolchain/native-library.ts). The objects are compiled from C by the clang of the
// toolchain, for each object format; crates and whole programs are in tests of their own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { objectSection, objectSymbols, renameSymbols } from "../src/driver/toolchain/archive.ts";
import { checkDistinct, readNativeLibrary } from "../src/driver/toolchain/native-library.ts";
import { extractMembers } from "../src/driver/project/prefix.ts";
import { LAYOUT_HASH } from "../src/driver/toolchain/layout-hash.gen.ts";
import { rustTriple } from "../src/util/target.ts";
import { ar, elf, enc } from "./support/archive-builder.mjs";
import { COLD_START_MS, spawnWatch, waitForMatch, watchCache, watchDir } from "./support/watch-process.mjs";
import { locateTools } from "./support/native-tools.mjs";

const { clang } = locateTools(fileURLToPath(new URL("../../../", import.meta.url)));
// lld under the name the host's toolchain has: it links ELF under every one of them with -flavor, while clang looks for ld.lld only
const lld = execFileSync(clang, ["--print-prog-name=" + (process.platform === "darwin" ? "ld64.lld" : "ld.lld")], { encoding: "utf8" }).trim();
const ABI = { triple: "x86_64-unknown-linux-gnu", layoutHash: "00000000000000aa", version: "2.0.0" };
const library = (more = {}) => ({ k: "library", version: "2.0.0", triple: ABI.triple, layoutHash: ABI.layoutHash, ...more });
const entry = (name, module = "lith:native:demo") => ({ k: "fn", rt: 1, m: module, sym: "lithapp_" + name, name, abi: "status-out", params: [], result: { kind: "void" } });
const manifest = rows => enc(rows.map(row => JSON.stringify(row) + "\n").join(""));
const host = { readFile: path => readFileSync(path), fileSha256: path => createHash("sha256").update(readFileSync(path)).digest("hex") };

function compile(dir, name, source, target) {
  const file = join(dir, name);
  writeFileSync(file + ".c", source);
  execFileSync(clang, [...(target === undefined ? [] : ["--target=" + target]), "-O1", "-ffreestanding", "-ffunction-sections", "-c", file + ".c", "-o", file + ".o"]);
  return readFileSync(file + ".o");
}
/** A C declaration that writes the rows into the manifest section. */
const section = rows => `__asm__(".pushsection .lith_manifest,\\"e\\",%progbits\\n.ascii ${JSON.stringify(JSON.stringify(rows.map(row => JSON.stringify(row)).join("\n") + "\n")).slice(1, -1)}\\n.popsection");`;

test("renamed symbols are the same symbols in every object format, and nothing else changes", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "native-rename-"));
  const source = `
    extern int outside(int);
    extern int optional_reference(void) __attribute__((weak));
    static __attribute__((noinline)) int local(int n) { return outside(n) + 1; }
    int short1(int n) { return local(n); }
    int a_name_longer_than_eight_bytes(int n) { return short1(n) + (optional_reference ? optional_reference() : 0); }
    int kept(int n) { return a_name_longer_than_eight_bytes(n); }
    __attribute__((section(SECTION))) const char note[] = "in a section of its own";`;
  for (const [target, prefix, segment, name] of [
    ["x86_64-unknown-linux-gnu", "", "", ".a_section_with_a_long_name"], ["aarch64-unknown-linux-gnu", "", "", ".a_section_with_a_long_name"],
    ["armv7-unknown-linux-gnueabihf", "", "", ".a_section_with_a_long_name"], ["arm64-apple-macos13", "_", "__DATA", "__own"], ["x86_64-pc-windows-msvc", "", "", ".own"],
  ]) {
    const where = segment === "" ? name : segment + "," + name;
    const before = compile(dir.path, "o", `#define SECTION "${where}"\n` + source, target);
    const names = new Map(["short1", "a_name_longer_than_eight_bytes", "outside", "optional_reference"].map(n => [prefix + n, prefix + n + ".lib0123"]));
    const old = objectSymbols(before);
    assert.ok(old.defined.includes(prefix + "short1") && old.undefined.includes(prefix + "outside"), target);
    const after = renameSymbols(before, n => names.get(n));
    const renamed = list => list.map(n => names.get(n) ?? n);
    assert.deepEqual(objectSymbols(after), { defined: renamed(old.defined), undefined: renamed(old.undefined) }, target);
    assert.deepEqual(Buffer.from(objectSection(after, segment, name)), Buffer.from(objectSection(before, segment, name)), target);
    // Another reader agrees, about the weak reference too
    const file = join(dir.path, "renamed.o");
    writeFileSync(file, after);
    const relocatable = target.includes("linux") ? execFileSync(lld, ["-flavor", "gnu", "-r", file, "-o", file + ".r"]) : undefined;
    if (relocatable !== undefined) assert.deepEqual(objectSymbols(readFileSync(file + ".r")).defined.toSorted(), renamed(old.defined).toSorted(), target);
    assert.equal(renameSymbols(before, () => undefined), before, "nothing to rename");
  }
});

test("two libraries with the same symbols keep their own, and only the members a program needs are linked", { skip: process.platform !== "linux" && "requires Linux" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "native-two-"));
  const triple = "native";
  const build = (name, value) => {
    const members = [
      ["entry", `${section([library({ triple }), entry(name, "lith:native:" + name)])} extern int helper(void); int lithapp_${name}(void) { return helper(); }`],
      // The personality of Rust's standard library is such a symbol: every library has one, and they may differ
      ["helper", `int state = ${value}; int helper(void) { return state++; }`],
      ["unused", `extern int nowhere(void); int unused(void) { return nowhere(); }`],
    ].map(([part, source]) => ({ name: part + ".o", data: compile(dir.path, name + "-" + part, source) }));
    const file = join(dir.path, name + ".a");
    writeFileSync(file, ar(members));
    return readNativeLibrary(host, file, { ...ABI, triple });
  };
  const libraries = [build("one", 10), build("two", 20)];
  checkDistinct(libraries, new Set());
  assert.deepEqual(libraries.map(l => l.provides), [["lith:native:one"], ["lith:native:two"]]);
  const main = compile(dir.path, "main", `extern int lithapp_one(void), lithapp_two(void); int helper(void) { return 1000; }
    int main(void) { lithapp_one(); return lithapp_one() + lithapp_two() == 31 && helper() == 1000 ? 0 : 1; }`);
  const extracted = extractMembers(libraries.map(l => l.symbols()), objectSymbols(main));
  assert.deepEqual(extracted.map(set => [...set].toSorted()), [[0, 1], [0, 1]], "the unused member stays out");
  const objects = libraries.flatMap((l, n) => [...extracted[n]].map(member => {
    const file = join(dir.path, `linked-${n}-${member}.o`);
    writeFileSync(file, l.object(member));
    return file;
  }));
  const exe = join(dir.path, "main");
  execFileSync(clang, ["-fuse-ld=lld", join(dir.path, "main.o"), ...objects, "-o", exe]);
  execFileSync(exe);
});

test("edits apply to a running program with two libraries, a Worker calls them, and a new archive is announced", { timeout: COLD_START_MS + 110000, skip: process.platform !== "linux" && "requires Linux" }, async t => {
  const dir = watchDir(t, "native-watch-");
  // A scalar entry is a plain C function: the first argument is where it would say that it failed
  const build = (name, factor) => {
    const file = join(dir, name + ".a"), number = { kind: "number", repr: "f64" };
    const rows = [library({ triple: rustTriple(process.platform, process.arch), layoutHash: LAYOUT_HASH[64] }),
      { k: "module", m: "lith:native:" + name, owner: "watch-test", source: "lith:native:" + name },
      { ...entry(name, "lith:native:" + name), name: "times", abi: "scalar", params: [{ name: "n", type: number }], result: number }];
    writeFileSync(file, ar([{ name: "o.o", data: compile(dir, name, `${section(rows)}
      double helper(double n) { return n * ${factor}; } double lithapp_${name}(unsigned char *failed, double n) { return helper(n); }`) }]));
    return file;
  };
  const files = [build("one", 10), build("two", 100)];
  const main = join(dir, "main.ts");
  const source = value => `import { Worker } from "lith:worker";
import { times as one } from "lith:native:one";
import { times as two } from "lith:native:two";
const value = (): number => ${value};
let last = 0;
setInterval(() => { const v = value(); if (v !== last) { last = v; console.error("value=" + v); } }, 10);
new Worker(new URL("./worker.ts", import.meta.url)).on("message", (m: unknown) => console.error("worker=" + String(m)));
`;
  writeFileSync(join(dir, "worker.ts"), 'import { parentPort } from "lith:worker";\nimport { times as one } from "lith:native:one";\nimport { times as two } from "lith:native:two";\nparentPort!.postMessage(one(3) + two(3));\n');
  writeFileSync(main, source("one(1) + two(1)"));
  await using w = spawnWatch(main, watchCache(), files.flatMap(file => ["--lib", file]));
  await waitForMatch(w.getStderr, /value=110\b/, COLD_START_MS);
  await waitForMatch(w.getStderr, /worker=330\b/);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, source("one(2) + two(1)"));
  await waitForMatch(w.getStderr, /value=120\b/);
  assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
  build("two", 1000);
  await waitForMatch(w.getStderr, /\[hot-notice\] .*two\.a changed; run lith watch again/);
});

test("an archive that does not fit is refused with the reason", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "native-refused-"));
  const file = join(dir.path, "demo.a");
  const read = (rows, members = []) => {
    writeFileSync(file, ar([{ name: "m.o", data: elf([{ name: ".lith_manifest", data: manifest(rows) }]) }, ...members]));
    return readNativeLibrary(host, file, ABI);
  };
  assert.equal(read([{ k: "runtime" }, entry("f")]), undefined, "one with a runtime is no library");
  const later = { ...entry("g"), result: { kind: "async", value: { kind: "void" } } };
  for (const [more, rows, own] of [[{}, [entry("f")], false], [{}, [entry("f"), later], true], [{ tokioHosted: false }, [later], true], [{ tokioHosted: true }, [later], false]]) {
    assert.equal(read([library(more), ...rows]).ownTokio, own, "threads of its own: " + JSON.stringify(more));
  }
  assert.throws(() => read([entry("f")]), /demo\.a is no native module/);
  assert.throws(() => read([library()]), /demo\.a exports nothing/);
  assert.throws(() => read([library({ triple: "aarch64-apple-darwin" }), entry("f")]), /was built for aarch64-apple-darwin, the program is for x86_64-unknown-linux-gnu/);
  assert.throws(() => read([library({ version: "1.0.0", layoutHash: "00000000000000bb" }), entry("f")]),
    /was built with Typelith 1\.0\.0 \(ABI 00000000000000bb\), this toolchain is Typelith 2\.0\.0 \(ABI 00000000000000aa\)\. Build it again/);
  assert.throws(() => read([library(), library({ version: "1.0.0" }), entry("f")]), /holds 2 versions of the crate typelith/);
  assert.throws(() => read([library(), entry("f", "lith:internal:system")]), /exports lith:internal:system, which belongs to the runtime/);
  assert.throws(() => read([library(), entry("f")]).symbols(), /lacks the entry lithapp_f/);
  assert.throws(() => read([library(), entry("f")], [{ name: "lto.o", data: new Uint8Array([0x42, 0x43, 0xc0, 0xde, 0]) }]).symbols(), /demo\.a\(lto\.o\) is LLVM bitcode/);
  // Another version with the same ABI fits
  const older = read([library({ version: "1.9.0" }), { k: "module", m: "lith:native:nice_name", owner: "demo", source: "lith:native:demo" }, entry("f"), { k: "feature", name: "rt" }]);
  assert.deepEqual(older.provides, ["lith:native:nice_name"]);
  assert.deepEqual(older.rows.map(row => row.k), ["fn", "module"]);
  assert.throws(() => checkDistinct([older, { ...older, file: "other.a" }], new Set()), /other\.a and .*demo\.a both have lith:native:/);
  assert.throws(() => checkDistinct([older], new Set(["lith:native:demo"])), /demo\.a and the toolchain both have/);
});
