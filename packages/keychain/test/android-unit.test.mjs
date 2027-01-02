// @lapisui/keychain on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import "../../bindgen-android/test-support/jni-shim.mjs";
import { PlatformError } from "@lapisui/capability-types";
import { KEYCHAIN_ERRORS, aad, accountFile, checkSize, keyAlias, open, seal, serviceDir, serviceOf, unlockedOnly } from "../src/host/android-map.ts";

const { jni } = await import("lith:ffi");
const { javaError } = await import("@typelith/bindgen-android/errors");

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
  assert.equal(javaError(new jni.JavaException("android.security.keystore.KeyPermanentlyInvalidatedException", "Key permanently invalidated"), KEYCHAIN_ERRORS).code, "KEY_INVALIDATED");
  assert.equal(javaError(new jni.JavaException("javax.crypto.AEADBadTagException", "error:1e000065"), KEYCHAIN_ERRORS).code, "CORRUPT");
  assert.equal(javaError(new jni.JavaException("java.lang.Thing", "boom"), KEYCHAIN_ERRORS).code, "INTERNAL");
  const passed = javaError(new PlatformError("TOO_LARGE", "x"), KEYCHAIN_ERRORS);
  assert.deepEqual([passed.code, passed.message], ["TOO_LARGE", "x"]);
});
