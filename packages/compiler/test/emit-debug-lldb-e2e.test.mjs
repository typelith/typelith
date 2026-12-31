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

it("LLDB stops in a function that release copied from another module, and shows it with its callers", t => {
  const lldb = findDebugger("lldb");
  if (!lldb) return t.skip("NOT RUN: no lldb (LITH_LLVM or PATH)");
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-dwarf-inline-"));
  const src = join(tmp.path, "main.ts"), exe = join(tmp.path, "main");
  writeFileSync(join(tmp.path, "scale.ts"), [
    "export const seen: number[] = [];",
    "export function scale(value: number, by: number): number {",
    "  const scaled = value * by;",
    "  const rounded = Math.floor(scaled);",
    '  if (rounded > 1e9) throw new RangeError("too large " + rounded);',
    "  return rounded + note(scaled);",
    "}",
    "function note(what: number): number {",
    "  const noted = what + 0.5;",
    "  seen.push(noted);",
    "  return noted;",
    "}",
  ].join("\n"));
  writeFileSync(src, [
    'import { scale, seen } from "./scale.js";',
    "function twice(n: number): number {",
    "  const doubled = n * 2;",
    "  seen.push(doubled);",
    "  return scale(doubled, 3);",
    "}",
    "for (const s of [1, 20]) if (seen.length < 100) console.log(twice(s + seen.length));",
  ].join("\n"));
  const debug = (...commands) => execFileSync(lldb, ["-b", "-x", ...["settings set target.disable-aslr false", ...commands].flatMap(c => ["-o", c]), exe], { encoding: "utf8" });
  for (const profile of [["--release"], []]) {
    buildProgram([src, ...profile, "--debug-info", "--jobs", "4", "-o", exe], {});
    // Each statement runs once in both calls of `twice`, also one of which the fast path was copied and the slow one is a call
    const lines = ["scale.ts:3", "scale.ts:4", "scale.ts:6", "scale.ts:9", "scale.ts:10", "main.ts:3", "main.ts:4"];
    // The call of the copied function has no instruction left in release: it is the line of its caller in the stack below
    if (profile.length === 0) lines.push("main.ts:5");
    const list = debug(...lines.map((l) => l.split(":")).map(([file, line]) => `breakpoint set -G true --file ${file} --line ${line}`), "run", "breakpoint list")
      .split("(lldb) breakpoint list")[1];
    const hits = lines.map((l, k) => `${l} ${list.match(new RegExp(`^${k + 1}: .*hit count = (\\d+)`, "m"))?.[1] ?? "no place"}`);
    assert.deepEqual(hits, lines.map((l) => `${l} 2`), profile.join());
    if (profile.length === 0) continue;
    // Not line 4: the copy of Math.floor begins there as well, and the LLDB on macOS shows its variables
    const output = debug("breakpoint set --file scale.ts --line 6", "run", "bt", "frame variable");
    assert.match(output, /stop reason = breakpoint/);
    // That one writes `twice [inlined] scale
    assert.match(output, /(?:`scale(?: \+ \d+)? at scale\.ts:6:\d+ \[inlined\]|`twice \[inlined\] scale(?: \+ \d+)? at scale\.ts:6:\d+ \[opt\])\n\s+frame #1: .*`twice\(.* at main\.ts:5:\d+/);
    assert.match(output.split("(lldb) frame variable")[1], /by = 3\n[^]*scaled = 6\n[^]*rounded = 6\n/);
  }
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
