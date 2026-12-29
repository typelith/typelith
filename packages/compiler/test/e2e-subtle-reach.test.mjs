// crypto.subtle selects the code of the algorithm written at the call. This reads the reachable definitions, not a size: when the form
// in which t5 writes a member read changes and fe/assemble/overload-facts.ts no longer recognises it, every branch stays and this fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { AssembledProgram } from "../src/fe/assemble/program.ts";
import { compileSource } from "./support/front-end.mjs";

const dir = new URL("../../../tests/prune/", import.meta.url);
const NATIVE = "lith:internal:system#";
/** The native crypto entries a program reaches, by the algorithm they belong to. */
const FAMILIES = {
  hmac: /hmacSha/i, gcm: /Gcm$/, derive: /derivationKey|hkdf|pbkdf2/i, ed25519: /ed25519/i, p256: /p256/i, p384: /p384/i, rsa: /rsaP/i,
};

async function families(name) {
  const file = new URL(name + ".ts", dir);
  const frontend = await compileSource(file, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
  const program = AssembledProgram.fromBacking(frontend.program.sharedBacking());
  const native = [...program.reachableDefs].filter((key) => key.startsWith(NATIVE));
  assert.ok(native.length > 0, "no native entries: the key form changed");
  return Object.keys(FAMILIES).filter((family) => native.some((key) => FAMILIES[family].test(key.slice(NATIVE.length))));
}

const expected = {
  "subtle-digest": [], "subtle-hmac": ["hmac"], "subtle-gcm": ["gcm"], "subtle-hkdf": ["derive"], "subtle-ed25519": ["ed25519"],
  "subtle-p256": ["p256"], "subtle-p384": ["p384"], "subtle-rsa": ["rsa"],
  "subtle-all": Object.keys(FAMILIES),
};
for (const [name, want] of Object.entries(expected)) {
  test(name + " reaches only its algorithm's native entries", async () => {
    assert.ok(readFileSync(fileURLToPath(new URL(name + ".ts", dir)), "utf8").includes("crypto.subtle"));
    assert.deepEqual(await families(name), want);
  });
}
