// @lapisui/passkeys on Android: dev/release E2E.
// On AOSP images without Google Play services / CredentialProviderService, asserts isPasskeySupported() === false and
// typed HARDWARE_UNAVAILABLE errors matching `cmd package query-services`. Live passkey ceremony is NOT RUN without GMS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2epasskeys";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK probes CredentialManager and reports typed errors without Play services (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/passkeys-main.ts"), appId: APP, name: "E2EPasskeys", mode });
    try {
      installAndStart(built.apk, APP);
      const res = JSON.parse(waitLog(afterPrefix("result "), "result"));
      const providers = shell("cmd", "package", "query-services", "-a", "android.service.credentials.CredentialProviderService");
      const hasProvider = !/No services found/.test(providers);
      assert.equal(res.supported, hasProvider, `isPasskeySupported matched query-services (${providers.trim()})`);
      if (!hasProvider) {
        assert.equal(res.createCode, "HARDWARE_UNAVAILABLE");
        assert.equal(res.authCode, "HARDWARE_UNAVAILABLE");
      }
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

test("live CredentialManager passkey registration/authentication ceremony", {
  skip: "NOT RUN: AOSP emulator image lith35 lacks Google Play services / CredentialProviderService (requires GMS image)",
}, () => {});
