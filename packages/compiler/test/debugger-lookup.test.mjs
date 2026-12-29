import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { findDebugger } from "./support/debugger.mjs";

for (const name of ["lldb", "gdb"]) {
  it(`${name} comes from the LLVM bin, then PATH`, t => {
    const dir = mkdtempSync(join(tmpdir(), "debugger-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = join(dir, "bin"), tool = join(bin, name);
    mkdirSync(bin);
    for (const k of ["PATH", "LITH_LLVM"]) {
      const old = process.env[k];
      t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
    }
    process.env.PATH = dir;
    process.env.LITH_LLVM = bin;
    assert.equal(findDebugger(name), undefined);
    symlinkSync(process.execPath, join(dir, name));
    assert.equal(findDebugger(name), name);
    symlinkSync(process.execPath, tool);
    assert.equal(findDebugger(name), tool);
    // an installed but broken debugger is an error, not an absent one
    rmSync(tool);
    writeFileSync(tool, "", { mode: 0o644 });
    assert.throws(() => findDebugger(name), { code: "EACCES" });
  });
}
