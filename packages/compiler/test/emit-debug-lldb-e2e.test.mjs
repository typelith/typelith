// Keep a real recursive frame through M3 and LLVM inlining at -O2.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempDisposableSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { parseArgs } from "../src/driver/cli.ts";
import { findDebugger } from "./support/debugger.mjs";
import { buildProgram } from "./support/build-program.mjs";

const root = resolve(import.meta.dirname, "../../..");

it("accepts -g for dev and release and rejects contradictory flags", () => {
  assert.ok(parseArgs(["build", "-g"]).flags.has("--debug-info"));
  assert.ok(parseArgs(["build", "--release", "--debug-info"]).flags.has("--debug-info"));
  assert.throws(() => parseArgs(["build", "--no-line-tables", "-g"]), /--debug-info/);
  assert.throws(() => parseArgs(["check", "-g"]), /--debug-info/);
});

it("LLDB reads parameters and SSA locals at a TypeScript breakpoint in release", t => {
  const lldb = findDebugger("lldb");
  if (!lldb) return t.skip("NOT RUN: no lldb (LITH_LLVM or PATH)");
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-dwarf-"));
  const dir = tmp.path;
  const src = join(dir, "dwarf_probe.ts"), exe = join(dir, "probe");
  writeFileSync(src, [
    "function probe(label: string, n: number, boxed: unknown, dict: Map<string, number>): void {",
    "  if (n > 30) probe(label, n - 10, boxed, dict);",
    "  dict.set(label, n);",
    "  const total = n + 7;",
    "  const items = [n, total];",
    "  const point = { x: n, y: total };",
    "  console.log(label, total, items, dict, point, boxed);",
    "  console.log(total + 1);",
    "}",
    "const table = new Map<string, number>();",
    'table.set("hello", 25);',
    'probe("hello", 35, "world", table);',
  ].join("\n"));
  buildProgram([src, "--release", "--debug-info", "--jobs", "4", "-o", exe], {});
  if (process.platform === "darwin") {
    const verify = spawnSync("dwarfdump", ["--verify", `${exe}.dSYM`], { encoding: "utf8" });
    assert.equal(verify.status, 0, `dwarfdump --verify failed:\n${verify.stdout}\n${verify.stderr}`);
  }
  const commands = [
    "settings set target.disable-aslr false",
    `command script import "${join(root, "share/lith/lith_format.py")}"`,
    // At -O2 parameter registers may be reused by the time the locals exist.
    "breakpoint set --name probe", "run", "frame variable", "breakpoint delete 1",
    "breakpoint set --file dwarf_probe.ts --line 7", "continue", "frame variable",
  ];
  const output = execFileSync(lldb, ["-b", "-x", ...commands.flatMap(c => ["-o", c]), exe], { encoding: "utf8" });
  assert.match(output, /stop reason = breakpoint/);
  assert.match(output, /frame #0: .*probe\(.*dwarf_probe\.ts:7/);
  const [, entry, frame] = output.split("(lldb) frame variable");
  const args = entry.split("(lldb) breakpoint delete")[0];
  assert.match(frame, /n = 25/);
  assert.match(args, /label = .*"hello"/);
  assert.match(frame, /total = 32/);
  assert.match(frame, /items = .*Array\(2\) \[25\.0, 32\.0\]/);
  assert.match(args, /dict = .*Map\(1\) \{"hello" => 25\.0\}/);
  assert.match(frame, /point = .*Object#\d+ \{"x": 25\.0, "y": 32\.0\}/);
  assert.match(args, /boxed = .*"world"/);
});

// A constructor's receiver and a switch's lexical bindings are SSA variables with no source binding of their own.
it("a development build with -g compiles a receiver and switch bindings that meet a parameter", () => {
  const dir = mkdtempSync(join(tmpdir(), "lith-debug-synthetic-"));
  try {
    const src = join(dir, "main.ts"), exe = join(dir, "main");
    writeFileSync(src, [
      "class Count {",
      "  total = 0;",
      "  constructor(k: number) { const me = this; for (let i = 0; i < k; i++) me.total += i; this.total++; }",
      "}",
      "function pick(p: number, k: number): number {",
      "  switch (k) {",
      "    case 0: const y = p; for (let i = 0; i < 2; i++) k += y; return y + k;",
      "    default: return -1;",
      "  }",
      "}",
      "console.log(new Count(3).total, pick(5, 0));",
    ].join("\n"));
    buildProgram([src, "-g", "--jobs", "4", "-o", exe], {});
    assert.equal(execFileSync(exe, { encoding: "utf8" }), "4 15\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
