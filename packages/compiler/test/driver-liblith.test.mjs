import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { InlineArchive } from "../src/driver/toolchain/liblith.ts";
import { openTier0 } from "../src/driver/cache/store.ts";
import { createNodeDriverHost } from "../../host-node/src/driver-host.mjs";
import { compileUnit } from "../src/driver/codegen/llvm-task.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { ar, elf, enc } from "./support/archive-builder.mjs";
import { runLith } from "./support/lith.mjs";

test("selected archive bitcode inlines while external storage remains link-owned", () => {
  const llvm = openLlvm();
  const spec = { triple: llvm.hostTriple(), cpu: "generic", features: "", level: 2 };
  const machine = llvm.targetMachine(spec);
  const source = llvm.parse(enc(`
    @state = global i64 0
    @private_unused = internal global i64 99
    define i64 @hot(i64 %x) {
      %s = load i64, ptr @state
      %r = add i64 %s, %x
      ret i64 %r
    }
    define i64 @unused() { %s = load volatile i64, ptr @private_unused ret i64 %s }
  `), "runtime");
  const target = llvm.parse(enc(`
    @state = global i64 7
    declare i64 @hot(i64)
    define i64 @entry() { %r = call i64 @hot(i64 2) ret i64 %r }
  `), "program");
  try {
    const archive = ar([{ name: "rt.o", data: elf([
      { name: ".lith_manifest", data: enc('{"k":"inline","sym":"hot"}\n') },
      { name: ".llvmbc", data: source.writeBitcode() },
    ]) }]);
    const units = [{ symbols: { requiredRtEntries: ["hot"], referencedExternals: [] } }];
    const inline = new InlineArchive(llvm, archive, spec);
    const result = inline.select(units);
    assert.equal(result.members.length, 1);
    assert.notEqual(result.hash, inline.select([]).hash);
    target.link(result.members[0], "inline.bc", true);
    target.verify();
    target.setTarget(machine);
    target.runPasses("default<O2>", machine);
    assert.deepEqual(target.definedFunctions(), ["entry"]);
    assert.ok(target.emitObject(machine).length > 0);
    const stateful = llvm.parse(enc(`@private_state = internal global i64 0
      define i64 @hot() { %s = load volatile i64, ptr @private_state ret i64 %s }`), "private");
    try { assert.throws(() => stateful.extractInlinable(new Set(["hot"]), machine), /private mutable storage/); }
    finally { stateful.dispose(); }
  } finally { source.dispose(); target.dispose(); machine.dispose(); llvm.close(); }
});


test("Linux ARM compilation matches the archive baseline required for cross-language inlining", async () => {
  const { resolveToolchain } = await import("../src/driver/project/prefix.ts");
  const host = { platform: "linux", arch: "arm64", env: () => undefined, exists: () => true, join: (...s) => s.join("/") };
  const target = resolveToolchain(host, "aarch64-unknown-linux-gnu", { liblith: "rt.a", allocator: "alloc.o", linker: "clang" });
  assert.equal(target.cpu, "generic");
  const config = readFileSync(new URL("../../../crates/lith-prebuild/liblith.toml", import.meta.url), "utf8");
  const flags = config.match(/\[target\.aarch64-unknown-linux-gnu\]\n([^\n]+)/)[1];
  assert.equal(target.features, flags.match(/target-feature=([^"]+)/)[1]);
});

test("an inline member follows external callees but ignores unrelated units", () => {
  const llvm = openLlvm();
  const spec = { triple: llvm.hostTriple(), cpu: "generic", features: "", level: 2 };
  const member = (name, ir) => {
    const module = llvm.parse(enc(ir), name);
    try {
      return { name, symbols: [name], data: elf([{ name: ".llvmbc", data: module.writeBitcode() }]) };
    } finally { module.dispose(); }
  };
  try {
    const archive = [
      member("a", "declare i32 @b()\ndefine i32 @a() { %v = call i32 @b() ret i32 %v }"),
      member("b", "define i32 @b() { ret i32 7 }"),
      member("c", "define i32 @c() { ret i32 8 }"),
    ];
    const units = ["a", "c"].map(name => ({ symbols: { requiredRtEntries: [name], referencedExternals: [] } }));
    const inline = new InlineArchive(llvm, archive, spec);
    const both = inline.select(units);
    const a = inline.select([units[0]]);
    const c = inline.select([units[1]]);
    assert.equal(both.members.length, 3);
    assert.equal(a.members.length, 2, "a and the b it calls");
    assert.equal(c.members.length, 1);
    assert.equal(a.hash, new InlineArchive(llvm, archive, spec).select([units[0]]).hash);
  } finally { llvm.close(); }
});

test("a unit is verified once, after its last change", () => {
  const llvm = openLlvm();
  const spec = { triple: llvm.hostTriple(), cpu: "generic", features: "", level: 1 };
  const calls = [];
  const api = new Proxy(llvm.api, { get: (real, name) => typeof real[name] !== "function" ? real[name]
    : (...args) => { calls.push(name); return real[name](...args); } });
  Object.defineProperty(llvm, "api", { value: api, configurable: true });
  try {
    const unit = { name: "u", llText: "define i32 @f() { ret i32 1 }" };
    const object = compileUnit({}, llvm, { unit, spec, pipeline: "default<O1>", llPath: "u.ll", crashDir: undefined });
    assert.ok(object.length > 0);
    assert.deepEqual(calls.filter(name => /VerifyModule|SetModuleDataLayout|RunPasses/.test(name)),
      ["LLVMSetModuleDataLayout", "LLVMVerifyModule", "LLVMRunPasses"]);
  } finally {
    delete llvm.api;
    llvm.close();
  }
});

test("the reproduce command of a unit with inlined members fails the same way", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-inline-crash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = createNodeCliHost();
  const llvm = openLlvm();
  let failure;
  try {
    const member = llvm.parse(enc("define i32 @f() { ret i32 2 }"), "member");
    const bytes = member.writeBitcode();
    member.dispose();
    const unit = { name: "u", llText: "define i32 @f() { ret i32 1 }" }, llPath = join(dir, "u.ll");
    writeFileSync(llPath, unit.llText);
    const spec = { triple: llvm.hostTriple(), cpu: "generic", features: "", level: 1 };
    const inline = { hash: "0123456789abcdef", members: [bytes] };
    try { compileUnit(host, llvm, { unit, spec, pipeline: "default<O1>", llPath, crashDir: join(dir, "crash"), inline }); }
    catch (e) { failure = e; }
  } finally { llvm.close(); }
  assert.match(failure.message, /^u\.ll linking inline bitcode failed: liblith-inline-0\.bc: failed to link/);
  const argv = failure.reproduce.match(/'[^']*'|\S+/g).slice(1).map(a => a.startsWith("'") ? a.slice(1, -1) : a);
  const replay = await runLith(argv);
  assert.equal(replay.code, 1, replay.output);
  assert.match(replay.stderr, /u-[0-9a-f]{16}\.ll linking inline bitcode failed: liblith-inline-0\.bc: failed to link/);
  // the input is kept under its content, so that another failing unit of the same name leaves it alone; Windows quotes its own way
  const { reproduceCommand } = await import("../src/driver/codegen/llvm-task.ts");
  assert.match(argv[argv.indexOf("ll") + 1], /[/\\]u-[0-9a-f]{16}\.ll$/);
  assert.match(reproduceCommand("C:\\a b\\u.ll", { triple: "x86_64-pc-windows-msvc", cpu: "generic", features: "", level: 1 }, "default<O1>", undefined, "win32"),
    /--from ll "C:\\a b\\u\.ll" .*--features "" --llvm-pipeline "default<O1>"/);
});

test("an extraction is kept in the cache under the member, the symbols and the machine", () => {
  const llvm = openLlvm();
  const spec = { triple: llvm.hostTriple(), cpu: "generic", features: "", level: 2 };
  const dir = mkdtempSync(join(tmpdir(), "lith-bitcode-"));
  const member = (name, ir) => {
    const module = llvm.parse(enc(ir), name);
    try {
      return { name, symbols: [name], data: elf([{ name: ".llvmbc", data: module.writeBitcode() }]) };
    } finally { module.dispose(); }
  };
  let parsed = 0;
  const counted = { targetMachine: s => llvm.targetMachine(s), parse: (...a) => { parsed++; return llvm.parse(...a); } };
  try {
    const host = createNodeDriverHost({});
    const select = (archive, s = spec) => new InlineArchive(counted, archive, s, { store: openTier0(host, dir), version: "0".repeat(64) })
      .select([{ symbols: { requiredRtEntries: ["a"], referencedExternals: [] } }]);
    const b = member("b", "define i32 @b() { ret i32 7 }");
    const archive = [member("a", "declare i32 @b()\ndefine i32 @a() { %v = call i32 @b() ret i32 %v }"), b];
    const first = select(archive);
    assert.equal(parsed, 2);
    assert.deepEqual(select(archive), first, "kept, with the further member it asks for");
    assert.equal(parsed, 2);
    select(archive, { ...spec, level: 1 });
    assert.equal(parsed, 4, "another machine");
    const changed = select([member("a", "define i32 @a() { ret i32 1 }"), b]);
    assert.equal(parsed, 5, "other member bytes");
    assert.notEqual(changed.hash, first.hash);
  } finally { llvm.close(); rmSync(dir, { recursive: true, force: true }); }
});
