// @lapisui/keychain on Android: the pure parts, then end to end on the emulator. test/android/keychain-main.ts is built
// into a signed APK (dev and release) and started twice (the second process reads what the first one wrote through the real AndroidKeyStore
// daemon and the no-backup files). Ground truth: the platform's own file system (`run-as` on the debuggable dev build: the item files are
// under noBackupFilesDir, hold no plaintext, and a byte appended behind the app's back is CORRUPT), the AndroidKeyStore (the program asks
// KeyStore.containsAlias; deleting the entry makes the item KEY_INVALIDATED), and process death (a second process decrypts the first's items).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PlatformError } from "@lapisui/capability-types";
import { aad, accountFile, checkSize, codeOfJava, java, keyAlias, open, seal, serviceDir, serviceOf, unlockedOnly } from "../src/host/android-map.ts";
import { adb, afterPrefix, buildApk, clearPin, ensureEmulatorFingerprint, findUiCenter, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2ekeychain";
const skip = skipReason();
after(() => { if (!skip) clearPin(); });
registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-biometric.sh", stem: "android-biometric" });
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-signing.sh", stem: "android-signing" });

test("names, the envelope and the exception mapping", () => {
  assert.equal(serviceOf(undefined, "app.id"), "app.id");
  assert.equal(serviceOf({ service: "s" }, "app.id"), "s");
  assert.equal(accountFile("aé"), "61c3a9");
  assert.equal(serviceDir("x"), "78");
  assert.notEqual(keyAlias("s", true), keyAlias("s", false));
  assert.deepEqual([undefined, { accessibility: "whenUnlocked" }, { accessibility: "afterFirstUnlock" }, { accessibility: "whenUnlockedThisDeviceOnly" }].map(unlockedOnly), [false, true, false, true]);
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

for (const mode of ["dev", "release"]) {
  test(`AndroidKeyStore signs across app restarts and invalidates a held key (${mode})`, { skip }, async () => {
    const app = APP + ".signing";
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/signing-main.ts"), appId: app, name: "Signing", mode });
    try {
      installAndStart(built.apk, app, { before: () => {
        assert.match(shell("pm", "clear", app), /Success/);
        shell("wm", "dismiss-keyguard");
      } });
      const key = waitLog(afterPrefix("created "), "created", { seconds: 30 });
      assert.match(key, /^system 04[0-9a-f]{128}$/);
      adb("shell", "am", "force-stop", app);
      adb("logcat", "-c");
      const start = adb("shell", "am", "start", "-n", app + "/lith.lapis.LapisActivity");
      assert.equal(start.status, 0, start.stderr);
      assert.equal(waitLog(afterPrefix("reopened "), "reopened"), key);
      assert.equal(waitLog(afterPrefix("stale "), "stale"), "KEY_INVALIDATED");
      assert.equal(waitLog(afterPrefix("deleted "), "deleted"), "KEY_INVALIDATED");
    } finally { stopApp(app); built.cleanup(); }
  });

  test(`a lith APK keeps secrets in the real AndroidKeyStore through @lapisui/keychain (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/keychain-main.ts"), appId: APP, name: "E2EKeychain", mode });
    const debuggable = mode === "dev";
    try {
      installAndStart(built.apk, APP);
      const rt = JSON.parse(waitLog(afterPrefix("roundtrip "), "roundtrip"));
      assert.deepEqual(rt, {
        alice: "p4ss ✓ ünï", blob: true, missing: null, svc2: "other-service", svc2Missing: null, locked: "unlocked-only", large: "TOO_LARGE",
        keys: { appDefault: true, svc2: true, appUnlocked: true, nobody: false },
      });
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("after "), "after")), { alice: "overwritten", blob: null });
      if (debuggable) {
        // the platform's file system: ciphertext files in the no-backup directory, no plaintext anywhere under the app's data
        const root = `/data/user/0/${APP}/no_backup/lith-keychain`;
        const files = shell("run-as", APP, "find", root, "-type", "f").trim().split("\n").filter(Boolean);
        const names = files.map(f => f.slice(root.length + 1));
        assert.ok(names.includes(`${serviceDir(APP)}/${accountFile("alice")}`), `the alice item file exists (${names.join(" ")})`);
        assert.ok(!names.some(n => n.endsWith(accountFile("blob"))), "the deleted item's file is gone");
        assert.ok(names.some(n => n.startsWith(`${serviceDir("svc2")}/`)), "svc2 has its own directory");
        assert.ok(!names.some(n => n.endsWith(".tmp")), "no staged temp file is left behind (atomic rename)");
        const grep = shell("run-as", APP, "sh", "-c", `'grep -rl -e overwritten -e p4ss -e tamper-me /data/user/0/${APP} 2>/dev/null'`).trim();
        assert.equal(grep, "", `no plaintext on disk under the app's data (found in: ${grep})`);
        const mode0 = shell("run-as", APP, "stat", "-c", "%a", `${root}/${serviceDir(APP)}/${accountFile("alice")}`).trim();
        assert.match(mode0, /^[0-6][0-6]0$/, `private to the app (mode ${mode0})`);
        // a byte appended behind the app's back breaks the GCM tag
        const tamper = shell("run-as", APP, "sh", "-c", `'printf X >> ${root}/${serviceDir(APP)}/${accountFile("tamper")}; echo $?'`).trim();
        assert.equal(tamper, "0");
      }
      assert.equal(JSON.parse(waitLog(afterPrefix("tampered "), "tampered", { seconds: 30 })), debuggable ? "CORRUPT" : "tamper-me-please");
      assert.equal(JSON.parse(waitLog(afterPrefix("invalidated "), "invalidated")), "KEY_INVALIDATED");
      assert.equal(JSON.parse(waitLog(afterPrefix("renewed "), "renewed")), "fresh-key");
      waitLog(ls => ls.includes("first-done") || undefined, "first-done");
      // process death: a new process decrypts what the first one stored (key in the keystore daemon, ciphertext on disk)
      adb("shell", "am", "force-stop", APP);
      adb("logcat", "-c");
      const start = adb("shell", "am", "start", "-n", `${APP}/lith.lapis.LapisActivity`);
      assert.equal(start.status, 0, start.stderr);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("second "), "second")), { persist: "survives-the-process", bytes: [9, 8, 7] });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });

  test(`a lith APK binds Keystore AES-GCM to BiometricPrompt.CryptoObject through @lapisui/keychain/biometric (${mode})`, { skip }, async () => {
    assert.ok(ensureEmulatorFingerprint(), "emulator has an enrolled fingerprint");
    const bioApp = `${APP}.bio`;
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/biometric-main.ts"), appId: bioApp, name: "E2EKeychainBio", mode });
    try {
      installAndStart(built.apk, bioApp, { before: () => { shell("input", "keyevent", "KEYCODE_HOME"); } });
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("initial "), "initial")), { missing: null, denySet: "PERMISSION_DENIED" });

      // 1. Encrypt with biometric-bound key: BiometricPrompt opens -> finger touch 1 unlocks Cipher
      waitLog(ls => ls.includes("set_start") || undefined, "set_start");
      assert.ok(findUiCenter(/<node[^>]*text="Store credential[^"]*"[^>]*>/), "BiometricPrompt appeared for setPassword");
      adb("emu", "finger", "touch", "1");
      waitLog(ls => ls.includes("set_done") || undefined, "set_done");

      if (mode === "dev") {
        const grep = shell("run-as", bioApp, "sh", "-c", `'grep -rl -e bio-secret /data/user/0/${bioApp} 2>/dev/null'`).trim();
        assert.equal(grep, "", "no plaintext biometric secret on disk");
      }

      // 2. interaction: "deny" fails without prompting
      assert.equal(JSON.parse(waitLog(afterPrefix("deny_get "), "deny_get")), "PERMISSION_DENIED");

      // 3. Cancel decrypt prompt -> USER_CANCELLED
      waitLog(ls => ls.includes("cancel_get_start") || undefined, "cancel_get_start");
      const cancelBtn = findUiCenter(/<node[^>]*text="Cancel"[^>]*>/);
      assert.ok(cancelBtn, "BiometricPrompt Cancel button appeared");
      adb("shell", "input", "tap", String(cancelBtn.x), String(cancelBtn.y));
      assert.equal(JSON.parse(waitLog(afterPrefix("cancel_get "), "cancel_get")), "USER_CANCELLED");

      // 4. Decrypt with biometric-bound key: finger touch 1 unlocks Cipher -> exact plaintext
      waitLog(ls => ls.includes("get_start") || undefined, "get_start");
      assert.ok(findUiCenter(/<node[^>]*text="Unlock credential[^"]*"[^>]*>/), "BiometricPrompt appeared for getPassword");
      adb("emu", "finger", "touch", "1");
      assert.equal(JSON.parse(waitLog(afterPrefix("got "), "got")), "bio-secret-✓");

      assert.equal(JSON.parse(waitLog(afterPrefix("after_delete "), "after_delete")), null);
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("input", "keyevent", "KEYCODE_HOME");
      stopApp(bioApp);
      built.cleanup();
    }
  });
}
