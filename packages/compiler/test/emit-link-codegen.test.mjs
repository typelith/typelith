import assert from "node:assert/strict";
import { it } from "node:test";
import { linkArgs } from "../src/driver/toolchain/link.ts";
import { emitModuleUnit } from "../src/emit/runtime/m5-program-units.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { lowerProgramDev } from "../src/mir/pipeline/dev-pipeline.ts";
import { programViewOf } from "../src/mir/ir/program-view.ts";
import { compileSource } from "./support/front-end.mjs";
import { checkoutRtBindings } from "./support/rt-table.mjs";

it("linker collects dead sections on Linux, Darwin and Windows, preserving input order", () => {
  const tc = { allocator: "alloc.o", liblith: "liblith.a", systemLibs: ["-lm"] };
  for (const [platform, flags] of [
    ["linux", ["-Wl,--gc-sections"]],
    ["darwin", ["-Wl,-dead_strip"]],
    // Match liblith's dynamic CRT and collect unreferenced COFF COMDATs.
    ["win32", ["-fms-runtime-lib=dll", "-Wl,/opt:ref"]],
  ]) {
    assert.deepEqual(linkArgs(tc, ["support.o", "mod.o", "root.o"], "prog", [], platform),
      ["-fuse-ld=lld", ...flags, "support.o", "mod.o", "root.o", "alloc.o", "liblith.a", "-o", "prog", "-lm"]);
  }
});

it("never functions are cold noinline but retain the returning exception-sentinel ABI", async () => {
  const fe = await compileSource(`
    export function fail(): never { throw "boom"; }
    export function normal(): number { return 7; }
    export function recover(): number { try { fail(); } catch { return 9; } }
    export function either(a: boolean): number {
      try { if (a) fail(); else fail(); } catch { return 9; }
    }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules);
  const mod = lowerProgramDev(view, fe.hirModules).find(m => m.mir1.moduleKey === "demo:main.ts");
  assert.ok(mod);
  const { llText } = emitModuleUnit(view, mod.mir1, mod.instances, checkoutRtBindings());
  const definition = name => {
    // Dev without the archive's hot capability: lithfn_<h> is the body itself, no trampoline.
    const start = llText.search(new RegExp(`^define [^@\\n]*@"${sym.fn(`demo:main.ts#${name}`)}"\\(`, "m"));
    assert.ok(start >= 0, `missing ${name}`);
    return llText.slice(start, llText.indexOf("\n}", start));
  };
  const fail = definition("fail");
  assert.match(fail, /\) cold noinline "no-jump-tables"="true" "disable-tail-calls"="true" \{/);
  assert.match(fail, /lithrt_isolate_set_exception/);
  assert.match(fail, /exc:\n  ret i64 /);
  assert.doesNotMatch(fail, /\bnoreturn\b/);
  const either = definition("either");
  assert.equal(either.split(`@"${sym.fn("demo:main.ts#fail")}"(`).length - 1, 2);
  assert.equal(either.match(/call void @lithrt_isolate_set_exception\(/g)?.length, 1, "one clear per handler");
  for (const line of llText.split("\n").filter(line => line.startsWith("define ") && !line.includes(sym.fn("demo:main.ts#fail")))) {
    assert.doesNotMatch(line, /\bcold\b|\bnoinline\b/);
  }
});

it("unused annotated calls retain their arguments and used calls still execute separately", async () => {
  const fe = await compileSource(`
    let counter = 0;
    function arg(): number { return ++counter; }
    /*@__NO_SIDE_EFFECTS__*/ export function marked(x: number): number { return x; }
    function plain(x: number): number { return x; }
    export function run(): number {
      const unused = marked(arg());
      const alsoUnused = /*#__PURE__*/ plain(arg());
      marked(arg());
      (/*#__PURE__*/ plain(arg()));
      plain(arg());
      return marked(arg()) + marked(arg());
    }
  `);
  const view = programViewOf(fe.program, undefined, fe.hirModules);
  const mod = lowerProgramDev(view, fe.hirModules).find(m => m.mir1.moduleKey === "demo:main.ts");
  const { llText } = emitModuleUnit(view, mod.mir1, mod.instances, checkoutRtBindings());
  const start = llText.search(new RegExp(`^define [^@\\n]*@"${sym.fn("demo:main.ts#run")}"\\(`, "m"));
  const body = llText.slice(start, llText.indexOf("\n}", start));
  for (const [target, count] of [["arg", 7], ["marked", 2], ["plain", 1]]) {
    assert.equal(body.split(`@"${sym.fn("demo:main.ts#" + target)}"(`).length - 1, count, target);
  }
});
