import assert from "node:assert/strict";
import { it } from "node:test";
import { archiveManifest, objectSection } from "../src/driver/toolchain/archive.ts";
import { ar, enc } from "./support/archive-builder.mjs";

// Two short section names, no symbols. The section bodies follow the table.
function coff(machine) {
  const row = enc('{"k":"inline","sym":"fast"}\n');
  const obj = Buffer.alloc(100 + row.length + 4);
  obj.writeUInt16LE(machine);
  obj.writeUInt16LE(2, 2);
  obj.write(".lith_m", 20);
  obj.writeUInt32LE(row.length, 36);
  obj.writeUInt32LE(100, 40);
  obj.write(".llvmbc", 60);
  obj.writeUInt32LE(4, 76);
  obj.writeUInt32LE(100 + row.length, 80);
  obj.set(row, 100);
  obj.set([66, 67, 192, 222], 100 + row.length);
  return obj;
}

for (const machine of [0x8664, 0xaa64]) {
  it('COFF ' + machine.toString(16) + ' manifest and inline bitcode', () => {
    const data = coff(machine);
    const inline = [];
    assert.deepEqual(archiveManifest(ar([{ name: "rt.obj", data }]), "rt.lib", inline), [{ k: "inline", sym: "fast" }]);
    assert.deepEqual(inline[0].symbols, ["fast"]);
    assert.deepEqual([...objectSection(inline[0].data, "", ".llvmbc")], [66, 67, 192, 222]);
    assert.equal(objectSection(data, "", ".lith"), undefined);
  });
}

it("COFF rejects truncated tables and invalid raw offsets", () => {
  const data = coff(0x8664);
  assert.throws(() => objectSection(data.subarray(0, 99), "", ".llvmbc"), /COFF/);
  for (const offset of [0, 90, 0xffffffff]) {
    data.writeUInt32LE(offset, 40);
    assert.throws(() => objectSection(data, "", ".lith_m"), /COFF/);
  }
});

it("only reserved ar indexes are excluded from COFF detection", () => {
  // A BSD index starts with a count, which may look like a COFF machine.
  const index = Buffer.from([0x64, 0x86, 0, 0]);
  const rows = archiveManifest(ar([
    { name: "__.SYMDEF_64 SORTED", bsd: true, data: index },
    { name: "__.SYMDEF.obj", data: coff(0x8664) },
  ]), "rt.lib");
  assert.deepEqual(rows, [{ k: "inline", sym: "fast" }]);
});
