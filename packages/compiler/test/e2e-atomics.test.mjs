import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { openLlvm } from "../../host-node/src/libllvm.mjs";
import { InlineArchive } from "../src/driver/toolchain/liblith.ts";
import { emitDevUnits, llvmPipeline } from "../src/driver/pipeline.ts";
import { cpuBaseline, readLiblithManifest } from "../src/driver/project/prefix.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { factoryArchive } from "./support/factory-archive.mjs";
import { compileSource } from "./support/front-end.mjs";

it("release Atomics uses the existing view and inlines all three SeqCst entries", async () => {
  const fe = await compileSource(`
    const a = new Int32Array(new SharedArrayBuffer(8));
    console.log(Atomics.load(a, 0), Atomics.add(a, 0, 1), Atomics.compareExchange(a, 0, 1, 2));
  `, { stdClosure: true });
  const bytes = readFileSync(factoryArchive());
  const manifest = readLiblithManifest(bytes);
  const units = emitDevUnits(fe, manifest, releaseLowering());
  const entries = ["load", "rmw", "cas"].map(op => "lithrt_bytes_atomic_" + op);
  const callers = units.filter(u => entries.some(name => u.symbols.requiredRtEntries.includes(name)));
  const llvm = openLlvm();
  try {
    const spec = { triple: llvm.hostTriple(), cpu: manifest.cpu || cpuBaseline(process.platform, process.arch),
      features: manifest.features ?? "", level: 2 };
    const fast = new InlineArchive(llvm, bytes, spec).select(callers);
    assert.ok(fast.members.length > 0);
    const machine = llvm.targetMachine(spec);
    try {
      for (const unit of callers) {
        for (const [body] of unit.llText.matchAll(/^define .*?^}/gms)) {
          if (entries.some(name => body.includes(name))) assert.doesNotMatch(body, /call .*@lithrt_slot_new/);
        }
        const mod = llvm.parse(new TextEncoder().encode(unit.llText), unit.name, false);
        try {
          for (const member of fast.members) mod.link(member, "inline.bc", true);
          mod.verify();
          mod.setTarget(machine);
          mod.runPasses(llvmPipeline(2), machine);
          // No undefined external atomic entry should remain in the actual object.
          const object = Buffer.from(mod.emitObject(machine));
          for (const name of entries) assert.ok(!object.includes(name + "\0"), name);
        } finally { mod.dispose(); }
      }
    } finally { machine.dispose(); }
  } finally { llvm.close(); }
});
