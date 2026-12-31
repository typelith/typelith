// A program built on Linux starts on a system that has the C library and nothing else: no libgcc_s.so.1, no libstdc++.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { SYSTEM_LIBRARIES } from "../../../tools/build/portable.mjs";

test("a program needs the libraries of glibc alone", { skip: process.platform !== "linux" && "Linux only" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "lith-needed-"));
  // With an exception, whose unwinder is what libgcc_s would be for
  writeFileSync(join(dir.path, "main.ts"), 'try { JSON.parse("{"); } catch (e) { console.log(e instanceof SyntaxError); }\n');
  for (const flags of [[], ["--release"]]) {
    const out = join(dir.path, "main");
    execFileSync(nativeLith(), ["build", "main.ts", ...flags, "-o", out], { cwd: dir.path, stdio: ["ignore", "ignore", "inherit"] });
    const needed = [...execFileSync("llvm-readelf", ["--dynamic", out], { encoding: "utf8" }).matchAll(/\(NEEDED\).*\[(.*)\]/g)].map(m => m[1]);
    assert.ok(needed.includes("libc.so.6"));
    assert.deepEqual(needed.filter(name => !SYSTEM_LIBRARIES.includes(name)), [], flags.join());
    assert.equal(execFileSync(out, { encoding: "utf8" }), "true\n");
  }
});
