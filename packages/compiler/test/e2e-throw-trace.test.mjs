// AD71-20 paired experiment: compile-time UTF-16 DWARF columns.
// The uncaught-exception stack trace prints identical `at <fn> (<file>:<line>:<col>)` frames with exact 1-based UTF-16
// code-unit columns (across ASCII, CJK, and non-BMP surrogate-pair emoji lines) whether the `.ts` source file is
// present on disk or completely deleted before running the compiled binary. Both dev and release.
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { compileSource } from "./support/front-end.mjs";
import { buildDev } from "./support/build-dev.mjs";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { readLiblithManifest, resolveToolchain, rustTriple } from "../src/driver/project/prefix.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { findLibLlvm, openLlvm } from "../../host-node/src/libllvm.mjs";
import { runtimeArchive } from "../../host-node/src/checkout-archive.mjs";
import { compileAllocator } from "../../host-node/src/allocator.mjs";

// Line numbers and 1-based UTF-16 column numbers are part of the assertions.
// Self-recursive guards keep both the MIR inliner and LLVM from folding frames in release mode.
const SOURCE = [
  "function inner(n: number): number {",                                  // 1
  "  if (n > 1) return inner(n - 1);",                                    // 2
  '  const 名前 = "😀"; if (n > 0) throw new Error("boom " + 名前 + n);',  // 3 -> `new Error` UTF-16 col 37 (UTF-8 byte 43, code-point 36)
  "  return n;",                                                          // 4
  "}",                                                                    // 5
  "function middle(n: number): number {",                                 // 6
  "  if (n > 9) return middle(n - 1);",                                   // 7
  '  const 絵文字 = "🚀漢字"; return inner(n) + 絵文字.length;',           // 8 -> `inner(n)` UTF-16 col 30 (UTF-8 byte 42, code-point 29)
  "}",                                                                    // 9
  'console.log("start");',                                                // 10
  'const 入口 = "🎉"; middle(1);',                                         // 11 -> `middle(1)` UTF-16 col 18 (UTF-8 byte 24, code-point 17)
].join("\n");

const SRC_LINES = SOURCE.split("\n");
const WANT_INNER_COL = SRC_LINES[2].indexOf("new Error") + 1;
const WANT_MIDDLE_COL = SRC_LINES[7].indexOf("inner(n)") + 1;
const WANT_TOP_COL = SRC_LINES[10].indexOf("middle(1)") + 1;

async function buildAndRunPaired(mode, source = SOURCE, extra) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const triple = rustTriple(process.platform, process.arch);
  const archive = runtimeArchive(root, triple);
  const manifest = readLiblithManifest(readFileSync(archive));
  const work = mkdtempSync(join(tmpdir(), "lith-throw-trace-"));
  const llvm = openLlvm(findLibLlvm());
  try {
    // LITH_LLVM, else the prefix's clang, else clang on PATH (an explicit archive + libLLVM needs no prefix)
    const binDirs = [process.env.LITH_LLVM, process.env.LITH_HOME && join(process.env.LITH_HOME, "bin"), ...(process.env.PATH ?? "").split(delimiter)];
    const clangName = process.platform === "win32" ? "clang.exe" : "clang";
    const clangDir = binDirs.find((d) => d && existsSync(join(d, clangName)));
    assert.ok(clangDir, "clang: set LITH_LLVM or LITH_HOME, or put clang on PATH");
    const clang = join(clangDir, clangName);
    const allocator = join(work, "allocator.o");
    compileAllocator(clang, join(root, "crates/lith-runtime/allocator/system.c"), allocator);
    const host = createNodeDriverHost();
    const toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: archive, allocator, linker: clang });
    const frontend = await compileSource(source, { stdClosure: true });
    const output = join(work, process.platform === "win32" ? "prog.exe" : "prog");
    await buildDev({
      frontend,
      host,
      llvm,
      toolchain,
      manifest: { ...manifest, framePointers: mode.lineTables, lineTables: mode.lineTables },
      lowerMir: mode.release ? releaseLowering() : undefined,
      llvmLevel: mode.release ? 2 : 1,
      workDir: join(work, "units"),
      output,
    });
    // Paired run 1: `.ts` source file PRESENT in cwd (matching the relative DIFile `main.ts`).
    const withSrcDir = join(work, "with-src");
    mkdirSync(withSrcDir, { recursive: true });
    const mainTs = join(withSrcDir, "main.ts");
    writeFileSync(mainTs, source);
    const withSource = spawnSync(output, [], { cwd: withSrcDir, encoding: "utf8" });

    // Paired run 2: DELETE `main.ts` so no `.ts` source exists anywhere on disk in cwd.
    rmSync(mainTs);
    const withoutSource = spawnSync(output, [], { cwd: withSrcDir, encoding: "utf8" });

    // Paired run 3: OVERWRITE `main.ts` with different ASCII-only text (proving zero disk re-read).
    writeFileSync(mainTs, "a\nb\nc\n");
    const withMutatedSource = spawnSync(output, [], { cwd: withSrcDir, encoding: "utf8" });
    return { withSource, withoutSource, withMutatedSource, extra: await extra?.(output) };
  } finally {
    llvm.close();
    rmSync(work, { recursive: true, force: true });
  }
}

const frames = (stderr) => stderr.split("\n").filter((l) => l.startsWith("    at "));

for (const [name, release] of [["dev", false], ["release", true]]) {
  test(
    `AD71-20 ${name}: identical UTF-16 stack traces with .ts source present vs deleted (CJK + non-BMP)`,
    { skip: process.platform !== "linux" && process.platform !== "darwin" && "ELF/Mach-O DWARF symbolizer only" },
    async () => {
      assert.equal(WANT_INNER_COL, 37);
      assert.equal(WANT_MIDDLE_COL, 30);
      assert.equal(WANT_TOP_COL, 18);
      const { withSource, withoutSource, withMutatedSource } = await buildAndRunPaired({ release, lineTables: true });
      assert.equal(withSource.status, 1, withSource.stderr);
      assert.equal(withoutSource.status, 1, withoutSource.stderr);
      assert.equal(withMutatedSource.status, 1, withMutatedSource.stderr);
      assert.equal(withSource.stdout, "start\n");
      assert.equal(withoutSource.stdout, "start\n");
      // Core paired invariant: byte-for-byte identical stack trace whether .ts source exists, is deleted, or is mutated.
      assert.equal(withoutSource.stderr, withSource.stderr, "stack trace diverged after deleting .ts source");
      assert.equal(withMutatedSource.stderr, withSource.stderr, "stack trace diverged after mutating .ts source");
      assert.match(withoutSource.stderr, /^Uncaught Error: boom 😀1$/m);
      const at = frames(withoutSource.stderr);
      const parsed = at.map((l) => {
        const m = /^    at (\S+) \(main\.ts:(\d+):(\d+)\)$/.exec(l);
        return m ? [m[1], Number(m[2]), Number(m[3])] : null;
      });
      if (!release) {
        assert.deepEqual(
          parsed.slice(0, 2),
          [["inner", 3, WANT_INNER_COL], ["middle", 8, WANT_MIDDLE_COL]],
          withoutSource.stderr,
        );
        assert.deepEqual(parsed[2]?.slice(1), [11, WANT_TOP_COL], withoutSource.stderr);
      } else {
        // Release may inline; throw site leads with exact UTF-16 col and top-level call closes with exact UTF-16 col.
        assert.deepEqual(parsed[0]?.slice(1), [3, WANT_INNER_COL], withoutSource.stderr);
        assert.deepEqual(parsed.at(-1)?.slice(1), [11, WANT_TOP_COL], withoutSource.stderr);
      }
    },
  );
}

test("dev retains the thrower and resumed step through an unhandled rejection", async () => {
  const { withSource, withoutSource } = await buildAndRunPaired({ release: false, lineTables: true }, [
    'function conflict(): void { throw new Error("conflict"); }',
    'async function save(): Promise<void> {',
    '  await Promise.resolve();',
    '  conflict();',
    '}',
    'save();',
  ].join("\n"));
  assert.equal(withSource.status, 1, withSource.stderr);
  assert.equal(withoutSource.stderr, withSource.stderr);
  assert.match(withSource.stderr, /^Uncaught Error: conflict$/m);
  if (process.platform === "linux" || process.platform === "darwin") {
    assert.match(withSource.stderr, /    at conflict \(main\.ts:1:\d+\)/);
    assert.match(withSource.stderr, /    at save@step \(main\.ts:4:\d+\)/);
  } else if (process.platform === "win32") {
    assert.deepEqual(frames(withSource.stderr), []);
  }
});

// Equal calls that set an error are not merged in dev: each keeps its own place. The message is the one of a release build.
for (const [where, guarded, line, column] of [
  ["the module", "const n: number = v as number;", 3, 19],
  ["a function", "function read(x: unknown): number { return x as number; } read(v);", 3, 44],
]) {
  test(`dev reports the file, line and column of a failed check in ${where}`, { skip: process.platform !== "linux" && process.platform !== "darwin" && "ELF/Mach-O DWARF symbolizer only" }, async () => {
    const { withSource } = await buildAndRunPaired({ release: false, lineTables: true }, [
      'const v: unknown = JSON.parse("true");',
      "if (v === 1) { const other: number = v as number; console.log(other + (v as unknown as string).length); }",
      guarded,
      "const s: string = v as string; console.log(s);",
    ].join("\n"));
    assert.equal(withSource.status, 1, withSource.stderr);
    assert.match(withSource.stderr, /^Uncaught TypeError: value does not match its declared type$/m);
    const at = frames(withSource.stderr).find(l => l.includes("(main.ts:"));
    assert.match(at ?? withSource.stderr, new RegExp(`\\(main\\.ts:${line}:${column}\\)`));
  });
}

test("without line tables the report is the Uncaught line only", async () => {
  const { withSource, withoutSource } = await buildAndRunPaired({ release: false, lineTables: false });
  assert.equal(withSource.status, 1, withSource.stderr);
  assert.equal(withoutSource.stderr, withSource.stderr);
  assert.match(withoutSource.stderr, /^Uncaught Error: boom 😀1$/m);
  assert.deepEqual(frames(withoutSource.stderr), []);
});

test("a program whose file was removed while it ran still names its frames", { skip: process.platform === "win32" && "requires Linux or macOS: Windows keeps the file of a running program" }, async () => {
  const { extra } = await buildAndRunPaired({ release: false, lineTables: true }, [
    'console.log("start");',
    'setTimeout(() => { throw new Error("late"); }, 500);',
  ].join("\n"), async (output) => {
    const child = spawn(output, []);
    const stderr = text(child.stderr);
    await once(child.stdout, "data");
    rmSync(output);
    return stderr;
  });
  assert.match(extra, /    at .*\(main\.ts:2:\d+\)/);
});
