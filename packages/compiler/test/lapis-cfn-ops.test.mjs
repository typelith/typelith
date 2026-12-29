// The Lapis compositorFn / derive macro encodes expression programs with the root TS encoder's opcodes and limits
// (packages/lapis-compiler/src/cfn/ops.ts: OP, VM_MAGIC, MAX_*); lith builds run it through lith-macro.ts → cfn/tir-lower.ts,
// and crates/lapis (src/wire.rs: VmOp, VM_*) loads and executes the programs. The two tables must agree entry by entry.
// No build or install: ops.ts has no imports, so Node's type stripping loads the source as is, and wire.rs is read as text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../../..");
const OPS_TS = resolve(LITH, "packages/lapis-compiler/src/cfn/ops.ts");
const WIRE_RS = resolve(LITH, "crates/lapis/src/wire.rs");

const CONST_RE = /^\s*pub const (\w+): u32 = (\d+);/gm;

function constants(text) {
  return Object.fromEntries([...text.matchAll(CONST_RE)].map(([, name, value]) => [name, Number(value)]));
}

function wire() {
  const rust = readFileSync(WIRE_RS, "utf8");
  const mod = /^pub mod VmOp \{([^}]*)\}/m.exec(rust);
  assert.ok(mod, `${WIRE_RS}: no \`pub mod VmOp\``);
  const top = constants(rust.replace(/^pub mod \w+ \{[^}]*\}/gm, ""));
  return { ops: constants(mod[1]), top };
}

test("cfn/ops.ts opcodes and limits match crates/lapis/src/wire.rs", async () => {
  const { OP, VM_MAGIC, MAX_CODE, MAX_CONST, MAX_REGS, MAX_IN, MAX_OUT } = await import(pathToFileURL(OPS_TS).href);
  const { ops, top } = wire();
  assert.ok(Object.keys(OP).length > 0 && Object.keys(ops).length > 0, "both opcode tables are non-empty");
  for (const [name, code] of Object.entries(OP)) assert.equal(code, ops[name], `OP.${name} vs VmOp::${name}`);
  for (const name of Object.keys(ops)) if (name !== "Count") assert.ok(name in OP, `VmOp::${name} missing from OP`);
  for (const name of ["VM_MAGIC", "VM_MAX_CODE", "VM_MAX_CONST", "VM_MAX_REGS", "VM_MAX_IN", "VM_MAX_OUT"]) {
    assert.equal(typeof top[name], "number", `${WIRE_RS}: no \`pub const ${name}: u32\``);
  }
  assert.deepEqual(
    { VM_MAGIC, MAX_CODE, MAX_CONST, MAX_REGS, MAX_IN, MAX_OUT },
    { VM_MAGIC: top.VM_MAGIC, MAX_CODE: top.VM_MAX_CODE, MAX_CONST: top.VM_MAX_CONST, MAX_REGS: top.VM_MAX_REGS, MAX_IN: top.VM_MAX_IN, MAX_OUT: top.VM_MAX_OUT },
  );
});
