import { it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeFfiSig, encodeFfiSig } from "../src/hir/intrinsics/ffi-sig.ts";
import { callThrough, ffiCallAbi } from "../src/emit/runtime/m5-ffi.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";

const rt = loadAbiManifest(JSON.parse(readFileSync(new URL("../../../crates/lith-abi/abi.gen.json", import.meta.url), "utf8")));
const record = (...fields) => ({ fields });
const vector = (...fields) => ({ fields, vector: true });
const mixed = record("double", "int32");
const large = record("int64", "int64", "int64");
const sysv = "x86_64-unknown-linux-gnu";
const win = "x86_64-pc-windows-msvc";
const arm = "aarch64-unknown-linux-gnu";

it("nested records round trip without changing the variadic boundary", () => {
  const sig = { ret: mixed, args: [record("pointer", mixed, vector("float", "float")), mixed], fixedArgs: 1 };
  assert.deepEqual(decodeFfiSig(encodeFfiSig(sig)), sig);
  for (const bad of ["void({})", "{void}()", "void({int8:})", "void({int8)", "void({int8}x)", "void({<float:int32>})", "void(<float:float>)"]) {
    assert.throws(() => decodeFfiSig(bad), /bad/);
  }
  assert.throws(() => ffiCallAbi(sig, undefined), /target triple/);
});

it("SysV rolls back both register banks, including the hidden result pointer", () => {
  const plan = (ret, ...args) => ffiCallAbi({ ret, args, fixedArgs: args.length }, sysv).args;
  const five = Array(5).fill("int32");
  assert.deepEqual(plan("void", ...five, mixed)[5].parts, ["double", "i32"]);
  assert.match(plan(large, ...five, mixed)[5].attr, /byval/);
  const exhausted = plan("void", ...Array(8).fill("float"), mixed, ...five, mixed);
  assert.match(exhausted[8].attr, /byval/);
  const pair = record("double", "double");
  // Arguments already on the stack cannot exhaust the other bank.
  assert.deepEqual(plan("void", ...Array(7).fill("int32"), pair).at(-1).parts, ["double", "double"]);
  assert.deepEqual(plan("void", ...Array(9).fill("double"), record("int64", "int64")).at(-1).parts, ["i64", "i64"]);
  const regs = plan("void", ...Array(6).fill("int32"), mixed, pair, pair, pair, pair);
  assert.match(regs[6].attr, /byval/);
  assert.deepEqual(regs.at(-1).parts, ["double", "double"]);
});

it("AAPCS64 recursively flattens HFAs up to four members and Win64 uses exact sizes", () => {
  const plan = (r, triple) => ffiCallAbi({ ret: r, args: [r], fixedArgs: 1 }, triple);
  const pair = record("double", "double");
  assert.deepEqual(plan(record(pair, pair), arm).args[0].parts, ["[4 x double]"]);
  assert.match(plan(record(pair, pair, "double"), arm).result.attr, /sret/);
  for (let n = 1; n <= 9; n++) {
    const p = plan(record(...Array(n).fill("uint8")), win);
    if ([1, 2, 4, 8].includes(n)) {
      assert.equal(p.ret, "i" + n * 8);
      assert.deepEqual(p.args[0].parts, [p.ret]);
    } else {
      assert.equal(p.ret, "void");
      assert.match(p.result.attr, /sret/);
      assert.deepEqual(p.args[0].parts, []);
      assert.doesNotMatch(p.args[0].attr, /byval/);
    }
  }
});

// Clang is the independent ABI oracle. No target SDK or linker required.
const f4 = vector("float", "float", "float", "float");
const probes = [
  ["V a,b", record(f4, f4)],
  ["V a", record(f4)],
  ["W a; int b", record(vector("float", "float"), "int32")],
  ["I a; W b", record(vector("int32", "int32"), vector("float", "float"))],
  ["double a; int b", mixed],
  ["float a,b,c", record("float", "float", "float")],
  ["double a,b,c", record("double", "double", "double")],
  ["unsigned char a,b,c", record("uint8", "uint8", "uint8")],
  ["long long a,b,c", large],
  ["float a; int b", record("float", "int32")],
  ["void *a; short b", record("pointer", "int16")],
  ["int a,b,c", record("int32", "int32", "int32")],
  ["float a; double b", record("float", "double")],
  ["signed char a; double b", record("int8", "double")],
];
const clang = [process.env.LITH_LLVM, process.env.LITH_HOME && join(process.env.LITH_HOME, "bin"), "/opt/homebrew/opt/llvm@23/bin"]
  .filter(Boolean).map(dir => join(dir, "clang")).find(file => existsSync(file)) ?? "clang";
function compile(triple, input, flags) {
  const r = spawnSync(clang, ["-target", triple, ...flags, "-"], { input, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

for (const triple of [sysv, arm, win, "aarch64-pc-windows-msvc", "x86_64-apple-darwin", "arm64-apple-darwin"]) {
  it("C record prototypes agree with clang and emitted calls cross-compile for " + triple, () => {
    const source = `typedef float V __attribute__((vector_size(16)));
      typedef float W __attribute__((vector_size(8)));
      typedef int I __attribute__((vector_size(8)));
` + probes.map(([fields], i) =>
      `typedef struct { ${fields}; } R${i}; R${i} probe${i}(R${i} a) { return a; }`).join("\n");
    const ir = compile(triple, source, ["-S", "-emit-llvm", "-x", "c", "-o", "-"]);
    const unit = new UnitBuilder("ffi", { ...rt, triple });
    probes.forEach(([, t], i) => {
      const sig = { ret: t, args: [t], fixedArgs: 1 };
      const plan = ffiCallAbi(sig, triple);
      const line = ir.split("\n").find(s => s.startsWith("define ") && s.includes("@probe" + i + "("));
      assert.ok(line, ir);
      const prototype = line.slice(7, line.lastIndexOf(")")+1)
        .replace(/\b(dso_local|noundef|dead_on_unwind|noalias|writable|dead_on_return) /g, "")
        .replaceAll("%struct.R" + i, plan.result.layout.memory).replace(/ %\d+/g, "");
      const params = [];
      if (!plan.result.parts.length) params.push("ptr" + plan.result.attr);
      const arg = plan.args[0];
      params.push(...(arg.parts.length ? arg.parts : ["ptr"]).map(ty => ty + arg.attr));
      assert.equal(plan.ret + " @probe" + i + "(" + params.join(", ") + ")", prototype);
      const cg = new CodeGen(unit);
      callThrough(cg, sig, "%fn", "%args", "%result");
      unit.define("caller" + i, {
        ret: "i64", params: ["ptr %iso", "ptr %heap", "ptr %fn", "ptr %args"], bare: true,
      }, ["entry:",
        ...cg.prologue, ...cg.lines, "  ret i64 %result", "exc:", "  ret i64 -1", "}"].join("\n"));
    });
    compile(triple, unit.finish("").llText, ["-c", "-x", "ir", "-o", "/dev/null"]);
  });
}

// Every place a call touches plain `char` widens it the way clang does on that target.
for (const triple of [sysv, arm, win, "aarch64-pc-windows-msvc", "aarch64-linux-android29", "x86_64-linux-android29", "arm64-apple-darwin"]) {
  it("plain char has clang's signedness in arguments, promotion and results on " + triple, () => {
    const ir = compile(triple, "int widen(char c) { return c; }", ["-S", "-emit-llvm", "-O1", "-x", "c", "-o", "-"]);
    const ext = /= (sext|zext) i8 /.exec(ir)?.[1];
    assert.ok(ext, ir);
    const emitted = (sig) => {
      const cg = new CodeGen(new UnitBuilder("ffi", { ...rt, triple }));
      callThrough(cg, sig, "%fn", "%args", "%result");
      return cg.lines.join("\n");
    };
    const fixed = emitted({ ret: "char", args: ["char"], fixedArgs: 1 });
    assert.match(fixed, new RegExp(`call i8 %fn\\(i8 ${ext === "sext" ? "signext" : "zeroext"} `));
    const widened = (text) => [...text.matchAll(/= (sext|zext) i8 /g)].map((m) => m[1]);
    assert.deepEqual(widened(fixed), [ext]);
    assert.deepEqual(widened(emitted({ ret: "void", args: ["int32", "char"], fixedArgs: 1 })), [ext]);
  });
}

// The dynamic bridge reads the same rows, including actual WinMD offsets.
// Clang checks the table itself as well as both call positions and the return.
const shared = readFileSync(new URL("../../../crates/lith-core/tests/fixtures/winrt/aggregate-abi.tsv", import.meta.url), "utf8")
  .trimEnd().split("\n").slice(1).map(row => row.split("\t"));
for (const [triple, column] of [[sysv, 2], [win, 3], [arm, 4], ["arm64-apple-darwin", 4], ["aarch64-pc-windows-msvc", 4]]) {
  it("fixed, returned and variadic aggregates match the WinRT reference table on " + triple, () => {
    const c = "typedef struct {float x,y;} Point; typedef float V __attribute__((vector_size(16)));\n" +
      shared.map(([fields], i) => 'typedef struct {' + fields + ';} R' + i + '; extern void sink' + i + '(R' + i +
        ',...); R' + i + ' fixed' + i + '(R' + i + ' x){sink' + i + '(x,x);return x;}').join("\n");
    const ir = compile(triple, c, ["-S", "-emit-llvm", "-x", "c", "-o", "-"]);
    shared.forEach((row, i) => {
      const t = decodeFfiSig(row[1] + "()").ret;
      const plan = ffiCallAbi({ ret: t, args: [t], fixedArgs: 1 }, triple);
      const a = plan.args[0];
      assert.equal(a.parts.length ? a.parts.join(", ") : a.attr.includes("byval") ? "byval" : "ptr", row[column], row[0]);
      const normalize = line => line.replace(/\b(dso_local|noundef|dead_on_unwind|noalias|writable|dead_on_return) /g, "")
        .replaceAll("%struct.R" + i, a.layout.memory).replace(/ %\d+/g, "");
      const params = r => (r.parts.length ? r.parts : ["ptr"]).map(p => p + r.attr).join(", ");
      const def = ir.split("\n").find(s => s.startsWith("define ") && s.includes("@fixed" + i + "("));
      const hidden = plan.result.parts.length ? "" : "ptr" + plan.result.attr + ", ";
      assert.equal(normalize(def.slice(7, def.lastIndexOf(")") + 1)),
        plan.ret + " @fixed" + i + "(" + hidden + params(a) + ")");
      const call = ir.split("\n").find(s => s.includes("call void ") && s.includes("@sink" + i + "("));
      const args = ffiCallAbi({ ret: "void", args: [t, t], fixedArgs: 1 }, triple).args;
      assert.equal(normalize(call.split("@sink" + i + "(")[1].slice(0, -1)), args.map(params).join(", "));
    });
  });
}
