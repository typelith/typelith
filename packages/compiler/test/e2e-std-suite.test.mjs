import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, createHmac, hkdfSync, pbkdf2Sync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { caseBinary, mainAsCase } from "./support/case-binary.mjs";
import { buildProgram, runProgram } from "./support/build-program.mjs";

const execFileAsync = promisify(execFile);
const cwd = fileURLToPath(new URL("../../../", import.meta.url));
const hex = bytes => Buffer.from(bytes).toString("hex");
const digest = createHash("sha256").update("abc").digest("hex");
function streamDigest() {
  const state = createHash("sha256");
  const chunk = Buffer.alloc(65536);
  for (let i = 0; i < 4096; i++) {
    chunk[0] = i & 255;
    state.update(chunk);
  }
  return state.digest("hex");
}
const vectors = [
  digest, digest, createHmac("sha256", "key").update("abc").digest("hex"),
  hex(hkdfSync("sha256", new Uint8Array(16), "abc", "abc", 16)),
  hex(pbkdf2Sync("password", "abc", 100, 16, "sha256")),
  "36 7 true 7", "true", "true", "true", "616263", "616263", "dir/abc,empty 616263",
];
// Single-algorithm symbol pruning for sha256 & gzip lives in e2e-algorithm-prune.test.mjs (hash-one / compress-one).
const cases = [
  ["http", ["false complete", "true aborted", "echo hello", "close 1000"]],
  ["net", ["4 true", "1 65", "1 66", "true 2 66", "1 65"]],
  ["algorithms", vectors],
  ["tar", ["false archive", "true archive"]],
];
const programs = caseBinary(Object.fromEntries(cases.map(([name]) => [name, mainAsCase(readFileSync(join(cwd, "tests/network", name + ".ts"), "utf8"))])),
  { args: ["--jobs", "2", "--release"] });
for (const [name, expected] of cases) {
  test("" + name, () => {
    assert.deepEqual(programs.run(name, { cwd, timeout: 15000 }).trimEnd().split("\n"), expected);
  });
}

// Linked alone: which symbols it leaves out is part of the test.
for (const [name, expected, present, absent] of [
  ["hash-stream", [streamDigest(), "update rejected", "digest rejected"],
    /lithapp_lith_HashState_update/, /lithapp_lith_Crypto_sha(1|384|512)|ed25519|p256|aes/i],
]) {
  test("" + name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "lith-std-suite-"));
    const bin = join(dir, name);
    try {
      buildProgram(["tests/network/" + name + ".ts", "--jobs", "2", "--release", "-o", bin], { cwd });
      const result = runProgram(bin, [], { cwd, timeout: 15000 });
      assert.deepEqual(result.trimEnd().split("\n"), expected);
      const { stdout: symbols } = await execFileAsync("nm", [bin], { encoding: "utf8", maxBuffer: 32 << 20 });
      const matches = symbols.split("\n").filter(line => absent.test(line));
      console.log(name, statSync(bin).size, "bytes,", matches.length, "forbidden symbols");
      assert.ok(present.test(symbols), "missing used symbol " + present);
      assert.deepEqual(matches, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
