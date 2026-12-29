import { locateTools, openNativeTools } from "./support/native-tools.mjs";
// end-to-end verification:
//   1. A pure arithmetic module (zero runtime fastpath calls) produces an L6 llvm-task key with fastpath === "none"
//      and skips linking archive fastpath bitcode.
//   2. On Linux, a --release build emits `cold noinline` for a `never`-returning function, places it in a
//      `.text.unlikely*` ELF section, and lets `--gc-sections` strip an unreachable dead function from the final binary.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compileDevObjects, emitDevUnits, llvmPipeline } from "../src/driver/pipeline.ts";
import { compileUnit, compileUnitCached, openObjCache } from "../src/driver/codegen/llvm-task.ts";
import { objKey } from "../src/driver/cache/keys.ts";
import { InlineArchive } from "../src/driver/toolchain/liblith.ts";
import { link } from "../src/driver/toolchain/link.ts";
import { resolveToolchain } from "../src/driver/project/prefix.ts";
import { factoryArchive } from "./support/factory-archive.mjs";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { encodeWtf8 } from "../src/hir/wire/wtf8.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { compileSource } from "./support/front-end.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");

/** Parse `readelf -W -S <obj>` into a map from section index to section name. */
function elfSectionNames(objPath) {
  const r = spawnSync("readelf", ["-W", "-S", objPath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `readelf -W -S ${objPath} failed: ${r.stderr}`);
  const sections = new Map();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*\[\s*(\d+)\]\s+(\S+)/.exec(line);
    if (m) sections.set(Number(m[1]), m[2]);
  }
  return sections;
}

/** Parse `readelf -W -s <file>` into a map from defined symbol name to its section index (number or special string). */
function elfDefinedSymbols(elfPath) {
  const r = spawnSync("readelf", ["-W", "-s", elfPath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `readelf -W -s ${elfPath} failed: ${r.stderr}`);
  const syms = new Map();
  for (const line of r.stdout.split("\n")) {
    // Num: Value Size Type Bind Vis Ndx Name
    const m = /^\s*\d+:\s+[0-9a-f]+\s+(?:0x)?[0-9a-f]+\s+\S+\s+\S+\s+\S+\s+(\S+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const ndx = m[1];
    const name = m[2];
    if (ndx === "UND" || ndx === "ABS") continue;
    syms.set(name, /^\d+$/.test(ndx) ? Number(ndx) : ndx);
  }
  return syms;
}

/** Look up a declaration by (moduleKey, name) in the GlobalDeclTable. */
function findDecl(decls, moduleKey, name) {
  for (let i = 1; i <= decls.size; i++) {
    const d = decls.getDecl(i);
    if (d !== undefined && d.moduleKey === moduleKey && d.name === name) return d;
  }
  return undefined;
}

const tools = locateTools(LITH, factoryArchive);

describe("fastpath='none' for pure arithmetic & Linux .text.unlikely* + --gc-sections", () => {
  if (tools.missing.length > 0) {
    // a test that cannot run FAILS (no-fake-green): the gate builds the toolchain and liblith.a first
    it("fails without native tools or liblith.a", () => {
      assert.fail(`E2E prerequisites missing (no silent skip): ${tools.missing.join("; ")}`);
    });
    return;
  }

  let work;
  let host;
  let llvm;
  let manifest;
  let archiveBytes;
  let allocator;
  let toolchain;
  let objVersion;

  before(() => {
    work = mkdtempSync(join(tmpdir(), "lith-e2e-fastpath-cold-"));
    host = createNodeDriverHost();
    ({ llvm, manifest, allocator, archiveBytes } = openNativeTools(LITH, tools, work));
    toolchain = resolveToolchain(host, llvm.hostTriple(), { liblith: tools.liblith, allocator, linker: tools.clang });
    objVersion = createHash("sha256").update(`e2e-fastpath-cold ${tools.libllvm}`).digest("hex");
  });

  after(() => {
    llvm?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  describe("pure arithmetic module: L6 fastpath='none'", () => {
    let pureUnit;
    let spec;
    let pipeline;
    let llPath;
    let llBytes;
    let expected;
    let units;

    before(async () => {
      const src = [
        "function mulAdd(a: number, b: number, c: number): number {",
        "  return a * b + c;",
        "}",
        "let acc = 0;",
        "for (let i = 1; i <= 10; i++) acc = mulAdd(acc, 2, i);",
        "",
      ].join("\n");
      const fe = await compileSource(src, { stdClosure: true });
      units = emitDevUnits(fe, manifest, releaseLowering());
      const entryMod = fe.program.entryModules[0];
      assert.ok(entryMod !== undefined, "entry module present");
      pureUnit = units.find((u) => u.name === sym.moduleUnit(entryMod));
      assert.ok(pureUnit !== undefined, `pure arithmetic unit ${sym.moduleUnit(entryMod)} emitted`);

      spec = { triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 2 };
      pipeline = llvmPipeline(2);
      llPath = join(work, `${pureUnit.name}.ll`);
      writeFileSync(llPath, pureUnit.llText);
      llBytes = encodeWtf8(pureUnit.llText);
      expected = objKey({
        objVersion, triple: spec.triple, cpu: spec.cpu, features: spec.features,
        pipeline, codegenLevel: spec.level, llBytes, fastpath: "none",
      });
    });

    it("the archive keeps the exception write boundary out of generated callers", () => {
      const archive = new InlineArchive(llvm, archiveBytes, spec);
      const select = name => archive.select([{ symbols: { requiredRtEntries: [name] } }]).members.length;
      assert.equal(select("lithrt_isolate_set_exception"), 0);
      for (const name of ["lithrt_isolate_exception", "lithrt_gc_release", "lithrt_slot_new"]) {
        assert.ok(select(name) > 0, name);
      }
    });

    it("a pure arithmetic unit selects no bitcode member, whatever its program selects, and is cached under fastpath='none'", () => {
      assert.doesNotMatch(pureUnit.llText, /\b(?:uwtable|landingpad|personality|invoke)\b/);
      const root = units.find(u => u.name === "prog_root").llText;
      assert.match(root, /@lith_intl_data_len = constant i64 0,/);
      assert.doesNotMatch(root, /\.incbin/);
      const archive = new InlineArchive(llvm, archiveBytes, spec);
      assert.ok(archive.select(units).members.length > 0, "the program's other units use inlinable entries");
      const inline = archive.select([pureUnit]);
      assert.equal(inline.members.length, 0);
      assert.equal(inline.hash, "none");

      const objCache = openObjCache(host, join(work, "tier0-pure-none"), objVersion);
      const compiled = compileUnitCached(host, objCache, () => llvm, { unit: pureUnit, spec, pipeline, llPath, llBytes, crashDir: undefined, inline });
      const cached = objCache.store.get("obj", expected.key);
      assert.ok(cached !== undefined, "L6 cache must hold entry keyed with fastpath='none'");
      assert.ok(Buffer.from(cached).equals(Buffer.from(compiled)), "cached bytes match compiled object");
    });
  });

  describe("Linux --release ELF sections & --gc-sections", () => {
    if (process.platform !== "linux") {
      it("NOT RUN: ELF .text.unlikely* / --gc-sections check requires Linux", (t) => {
        t.skip("requires Linux ELF toolchain");
      });
      return;
    }

    let built;
    let exe;
    let userUnit;
    let userObj;
    let coldSym;
    let deadSym;
    let deadObj;
    let callbacks;

    function probeObject(name, llText, entries) {
      const spec = { triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 2 };
      const inline = new InlineArchive(llvm, archiveBytes, spec).select([{ symbols: { requiredRtEntries: entries } }]);
      const llPath = join(work, name + ".ll");
      const obj = join(work, name + ".o");
      writeFileSync(llPath, llText);
      writeFileSync(obj, compileUnit(host, llvm, { unit: { name, llText }, spec, pipeline: llvmPipeline(2), llPath, inline }));
      return obj;
    }

    before(async () => {
      const src = [
        "function coldNeverAbort(code: number): never {",
        "  if (code < -1000) coldNeverAbort(code + 1);",
        '  throw new Error("fatal:" + code);',
        "}",
        "export function deadUnreachableSentinel(x: number): number {",
        "  return x * 1234567 + 89;",
        "}",
        "function first(x: number): number { return x + 21; }",
        "function second(x: number): number { return x * 2; }",
        "const callbacks = [first, second];",
        "const t = Date.now();",
        "if (t < 0) coldNeverAbort(t);",
        "console.log(callbacks[t % 2]!(21));",
        "",
      ].join("\n");
      const fe = await compileSource(src, { stdClosure: true });
      const entryMod = fe.program.entryModules[0];
      assert.ok(entryMod !== undefined, "entry module present");
      const coldDecl = findDecl(fe.program.decls, entryMod, "coldNeverAbort");
      const deadDecl = findDecl(fe.program.decls, entryMod, "deadUnreachableSentinel");
      assert.ok(coldDecl !== undefined, "coldNeverAbort decl found");
      assert.ok(deadDecl !== undefined, "deadUnreachableSentinel decl found");
      coldSym = sym.fn(coldDecl.defKey);
      deadSym = sym.fn(deadDecl.defKey);
      callbacks = ["first", "second"].map(name => findDecl(fe.program.decls, entryMod, name).defKey);

      const unitDir = join(work, "cold-release.units");
      exe = join(work, "cold-release");
      built = await compileDevObjects({
        frontend: fe, host, llvm, toolchain, manifest, workDir: unitDir, llvmLevel: 2, lowerMir: releaseLowering(),
      });
      const userIdx = built.units.findIndex((u) => u.name === sym.moduleUnit(entryMod));
      assert.ok(userIdx >= 0, "user release unit emitted");
      userUnit = built.units[userIdx];
      userObj = built.objects[userIdx];

      // If MIR reachability already dropped deadUnreachableSentinel before LLVM, also test --gc-sections
      // against an explicitly emitted dead function in an object linked alongside the program.
      const userSyms = elfDefinedSymbols(userObj);
      if (userSyms.has(deadSym)) {
        deadObj = userObj;
        await link(host, toolchain, built.objects, exe, manifest.links);
      } else {
        deadSym = "lith_test_dead_gc_sentinel";
        deadObj = join(unitDir, "dead-sentinel.o");
        const deadMod = llvm.parse(
          encodeWtf8(`define i64 @${deadSym}(i64 %x) {\n  %r = mul i64 %x, 1234567\n  ret i64 %r\n}\n`),
          "dead-sentinel.ll",
        );
        const machine = llvm.targetMachine({ triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 2 });
        try {
          deadMod.setTarget(machine);
          writeFileSync(deadObj, deadMod.emitObject(machine));
        } finally {
          deadMod.dispose();
          machine.dispose();
        }
        await link(host, toolchain, [...built.objects, deadObj], exe, manifest.links);
      }
    });

    it("inlining a release keeps the panic boundary in Rust, outside the caller's LSDA", () => {
      assert.match(userUnit.llText, /^declare .*@lithrt_\w+\(.*\) nounwind$/m);
      const obj = probeObject("release-probe", `
declare void @lithrt_gc_release(ptr, i64) nounwind
define void @release_probe(ptr %iso, i64 %value) {
  call void @lithrt_gc_release(ptr %iso, i64 %value)
  ret void
}`, ["lithrt_gc_release"]);
      const symbols = spawnSync("readelf", ["-Ws", obj], { encoding: "utf8" });
      assert.equal(symbols.status, 0, symbols.stderr);
      assert.match(symbols.stdout, /release_probe/);
      assert.match(symbols.stdout, /assert_counted_c/);
      assert.match(symbols.stdout, /push_full_zct_c/);
      assert.doesNotMatch(symbols.stdout, /lithrt_gc_release|panic_cannot_unwind/);
      assert.deepEqual([...elfSectionNames(obj).values()].filter(s => s.startsWith(".gcc_except_table")), []);
    });

    it("the last reference to a static closure controls its adapter even with another live closure", async () => {
      const [keep, drop] = callbacks;
      const before = elfDefinedSymbols(exe);
      // Model LLVM eliminating a use after the root has already been emitted.
      // Leave both declarations, both adapters and the entire original root in the link.
      const ll = userUnit.llText.replaceAll(`ptr @"${sym.sclo(drop)}"`, `ptr @"${sym.sclo(keep)}"`);
      assert.notEqual(ll, userUnit.llText);
      const obj = probeObject("one-callback", ll, userUnit.symbols.requiredRtEntries);
      const output = join(work, "one-callback");
      await link(host, toolchain, built.objects.map(o => o === userObj ? obj : o), output, manifest.links);
      const after = elfDefinedSymbols(output);
      for (const symbol of [sym.sclo, d => sym.cthunk(d, "default")]) {
        assert.ok(before.has(symbol(drop)) && before.has(symbol(keep)));
        assert.ok(after.has(symbol(keep)));
        assert.ok(!after.has(symbol(drop)), symbol(drop));
      }
    });

    it("never-returning function emits cold noinline and --gc-sections strips the unreachable dead function", () => {
      const run = spawnSync(exe, [], { encoding: "utf8" });
      assert.equal(run.status, 0, `release exe exited ${run.status}: ${run.stderr}`);
      assert.equal(run.stdout, "42\n");

      // LLVM IR must mark the never-returning function `cold noinline`.
      const coldDefLine = userUnit.llText.split("\n").find((l) => l.startsWith("define ") && l.includes(`@"${coldSym}"`));
      assert.ok(coldDefLine !== undefined, `expected LLVM definition for ${coldSym}`);
      assert.match(coldDefLine, /\bcold\s+noinline\b/, `expected cold noinline on ${coldSym}: ${coldDefLine}`);

      // Pre-link object must contain both the cold function and the dead sentinel.
      const objSyms = elfDefinedSymbols(userObj);
      assert.ok(objSyms.has(coldSym), `${coldSym} must be defined in ${userObj}`);
      const deadObjSyms = deadObj === userObj ? objSyms : elfDefinedSymbols(deadObj);
      assert.ok(deadObjSyms.has(deadSym), `${deadSym} must be defined in ${deadObj} before linking`);

      // Post-link ELF executable must keep the reachable cold function and strip the unreachable dead function via --gc-sections.
      const exeSyms = elfDefinedSymbols(exe);
      assert.ok(exeSyms.has(coldSym), `reachable cold function ${coldSym} must survive linking`);
      assert.ok(!exeSyms.has(deadSym), `unreachable dead function ${deadSym} must be stripped by --gc-sections`);
    });

    it("cold never-returning function is placed in a .text.unlikely* ELF section", () => {
      const sections = elfSectionNames(userObj);
      const syms = elfDefinedSymbols(userObj);
      const coldNdx = syms.get(coldSym);
      assert.equal(typeof coldNdx, "number", `${coldSym} must have a numeric ELF section index in ${userObj}`);
      const coldSection = sections.get(coldNdx);
      assert.ok(
        coldSection !== undefined && coldSection.startsWith(".text.unlikely"),
        `expected ${coldSym} in .text.unlikely* section, got ${JSON.stringify(coldSection)}`,
      );
    });
  });
});
