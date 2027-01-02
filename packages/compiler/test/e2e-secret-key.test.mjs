import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import * as nodeCryptoShim from "../../host-node/src/lith/crypto.mjs";
import { buildProgramAsync } from "./support/build-program.mjs";
import { compileSource } from "./support/front-end.mjs";

const cwd = join(import.meta.dirname, "../../..");
const program = join(import.meta.dirname, "../../../tests/webcrypto/secret-key.ts");
const dir = mkdtempSync(join(tmpdir(), "lith-secret-key-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("SecretKey native memory clearing, lifecycle, printing, Worker rejection, vectors, and 100k keys", async () => {
  const bin = join(dir, "secret-key");
  await buildProgramAsync([program, "--release", "--jobs", "2", "-o", bin], { cwd });

  const canary = "K9x7Qv4mZ2pR8wL5nJ3tB6yH1cF0dG8a"; // 32 bytes
  const secret = Buffer.from(canary);
  const { status, stdout, stderr } = spawnSync(bin, ["91", canary], {
    cwd,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 16 << 20,
  });
  assert.equal(status, 0, `stdout:\n${stdout}\nstderr:\n${stderr}`);
  assert.match(stdout, /ALL_SECRET_KEY_TESTS_OK\n$/);

  const combined = stdout + stderr;
  // No 8-byte window of the canary key may appear in stdout or stderr in ASCII, hex, base64url, or decimal list form.
  for (let at = 0; at + 8 <= secret.length; at++) {
    const part = secret.subarray(at, at + 8);
    for (const form of [
      part.toString(),
      part.toString("hex"),
      part.toString("base64url").slice(0, 10),
      [...part].join(","),
      [...part].join(", "),
    ]) {
      assert.ok(!combined.toLowerCase().includes(form.toLowerCase()), `key bytes leaked at offset ${at}: ${form}`);
    }
  }
});

test("type checker refuses direct SecretKey construction and raw byte keys for ciphers and signing", async () => {
  const libs = ["esnext", "lith.web", "lith"];
  for (const [code, bad] of [
    ["TS2673", 'import { SecretKey } from "lith:crypto";\nnew SecretKey();\n'],
    ["TS2740", 'import { aes256Gcm } from "lith:crypto";\naes256Gcm.seal(new Uint8Array(32), new Uint8Array(12), new Uint8Array(0), new Uint8Array(0));\n'],
    ["TS2740", 'import { ed25519 } from "lith:crypto";\ned25519.sign(new Uint8Array(32), new Uint8Array(0));\n'],
  ]) {
    await assert.rejects(() => compileSource(bad, { stdClosure: true }, {}, undefined, libs), new RegExp(code));
  }
});

test("host-node lith:crypto shim enforces SecretKey lifecycle, clearing, and inspection", () => {
  const { SecretKey, aes256Gcm, ed25519, hkdf, hmac, p256, pbkdf2, sha256, x25519 } = nodeCryptoShim;
  assert.throws(() => new SecretKey(), TypeError);
  const src = new Uint8Array(32).fill(7);
  const key = SecretKey.from(src);
  assert.ok(src.every((b) => b === 0));
  assert.equal(inspect(key), "SecretKey { length: 32 }");
  assert.throws(() => JSON.stringify(key), TypeError);
  assert.deepEqual({ ...key }, {});

  const nonce = new Uint8Array(12);
  const pt = new Uint8Array([1, 2, 3]);
  const ct = aes256Gcm.seal(key, nonce, pt, new Uint8Array(0));
  assert.deepEqual(aes256Gcm.open(key, nonce, ct, new Uint8Array(0)), pt);

  const a = x25519(), b = x25519();
  const ap = a.publicKey(), bp = b.publicKey();
  const s1 = a.agree(bp), s2 = b.agree(ap);
  assert.ok(s1.equals(s2));
  const derived = hkdf(sha256, s1, nonce, pt, 32);
  const pw = pbkdf2(sha256, "pw", nonce, 2, 32);
  assert.equal(hmac(sha256, derived, pt).length, 32);
  assert.equal(pw.length, 32);
  s1.close(); s2.close(); derived.close(); pw.close();

  for (const alg of [ed25519, p256]) {
    const sk = alg.generate();
    const sig = alg.sign(sk, pt);
    assert.equal(alg.verify(alg.publicKey(sk), pt, sig), true);
    sk.close();
    assert.throws(() => alg.sign(sk, pt), TypeError);
  }

  key.close();
  assert.equal(inspect(key), "SecretKey { length: 32 }");
  assert.throws(() => key.length, TypeError);
  assert.throws(() => key.exportBytes(), TypeError);
  assert.throws(() => aes256Gcm.seal(key, nonce, pt, new Uint8Array(0)), TypeError);
});
