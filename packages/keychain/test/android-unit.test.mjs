// @lapisui/keychain on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { PlatformError } from "@lapisui/capability-types";
import { aad, accountFile, checkSize, codeOfJava, java, keyAlias, open, seal, serviceDir, serviceOf, unlockedOnly } from "../src/host/android-map.ts";

test("names, the envelope and the exception mapping", () => {
  assert.equal(serviceOf(undefined, "app.id"), "app.id");
  assert.equal(serviceOf({ service: "s" }, "app.id"), "s");
  assert.equal(accountFile("aé"), "61c3a9");
  assert.equal(serviceDir("x"), "78");
  assert.notEqual(keyAlias("s", true), keyAlias("s", false));
  assert.deepEqual([undefined, { accessibility: "whenUnlocked" }, { accessibility: "afterFirstUnlock" }, { accessibility: "whenUnlockedThisDeviceOnly" }].map(unlockedOnly), [false, true, false, true]);
  assert.equal(unlockedOnly({ accessibility: "afterFirstUnlockThisDeviceOnly" }), false);
  assert.notDeepEqual(aad("s", "a"), aad("s", "b"));
  const iv = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), ct = new Uint8Array(20).fill(7);
  assert.deepEqual(open(seal(iv, ct)), { iv, ciphertext: ct });
  for (const bad of [new Uint8Array(0), Uint8Array.of(2, 12, 0), Uint8Array.of(1, 0, 1, 2, 3), Uint8Array.of(1, 12, 1, 2)]) assert.throws(() => open(bad), { code: "CORRUPT" });
  assert.throws(() => checkSize(new Uint8Array((1 << 20) + 1)), { code: "TOO_LARGE" });
  assert.equal(codeOfJava("android.security.keystore.KeyPermanentlyInvalidatedException: Key permanently invalidated"), "KEY_INVALIDATED");
  assert.equal(codeOfJava("javax.crypto.AEADBadTagException: error:1e000065"), "CORRUPT");
  assert.equal(codeOfJava("java.lang.Thing"), "INTERNAL");
  const thrown = (code, message) => { try { java(() => { throw new PlatformError(code, message); }); } catch (e) { return [e.code, e.message]; } };
  assert.equal(thrown("INTERNAL", "javax.crypto.AEADBadTagException: error:1e000065")[0], "CORRUPT", "the bridge reports a Java exception as INTERNAL");
  assert.deepEqual(thrown("TOO_LARGE", "x"), ["TOO_LARGE", "x"]);
});
