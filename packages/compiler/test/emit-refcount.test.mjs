// The inline counts change a header exactly as gc/count.rs does: pinned from IMMORTAL_COUNT on, untouched when static.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HF_STATIC, IMMORTAL_COUNT as M } from "../src/emit/ir/m5-abi.gen.ts";
import { CodeGen } from "../src/emit/functions/m5-codegen.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { loadAbiManifest } from "../src/emit/runtime/rt-signature.ts";
import { checkoutAbi } from "./support/rt-table.mjs";

test("inline retain and release saturate, and hand 1 and 0 to the runtime", () => {
  const table = loadAbiManifest(checkoutAbi, 64);
  const define = (op) => {
    const cg = new CodeGen(new UnitBuilder(op, table));
    cg.startLabel("entry");
    cg[op]("%v");
    return `define void @${op}(ptr %iso, i64 %v) {\n${[...cg.lines, "  ret void", "}"].join("\n").replaceAll(/, !\w+ !\d+/g, "")}\n`;
  };
  const cases = [];
  for (const flags of [0, HF_STATIC]) for (const rc of [0, 1, 2, M - 1, M]) cases.push([rc, flags]);
  using tmp = mkdtempDisposableSync(join(tmpdir(), "refcount-"));
  const dir = tmp.path;
  writeFileSync(join(dir, "counts.ll"), `declare void @lithrt_gc_release(ptr, i64)\n${define("retain")}${define("release")}`);
  writeFileSync(join(dir, "main.c"), `#include <stdint.h>
#include <stdio.h>
void retain(void *, uint64_t); void release(void *, uint64_t);
static int runtime;
void lithrt_gc_release(void *iso, uint64_t v) { runtime++; }
static _Alignas(16) uint32_t header[4];
static uint32_t run(void (*op)(void *, uint64_t), uint32_t rc, uint32_t flags) {
  header[0] = rc; header[1] = flags; runtime = 0; op(0, (uint64_t)(uintptr_t)header); return header[0];
}
int main(void) {
  static const uint32_t cases[][2] = { ${cases.map(([rc, flags]) => `{ ${rc}u, ${flags >>> 0}u }`).join(", ")} };
  for (unsigned i = 0; i < sizeof cases / sizeof *cases; i++) {
    uint32_t up = run(retain, cases[i][0], cases[i][1]), down = run(release, cases[i][0], cases[i][1]);
    printf("%u %u %d\\n", up, down, runtime);
  }
}`);
  execFileSync("clang", ["-O2", "-Wno-override-module", join(dir, "counts.ll"), join(dir, "main.c"), "-o", join(dir, "counts")]);
  const lines = execFileSync(join(dir, "counts"), { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(lines, cases.map(([rc, flags]) => {
    if (flags) return `${rc} ${rc} 0`;
    const slow = rc <= 1;
    return `${Math.min(rc + 1, M)} ${slow || rc === M ? rc : rc - 1} ${slow ? 1 : 0}`;
  }));
});
