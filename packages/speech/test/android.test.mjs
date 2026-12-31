// @lapisui/speech + /recognize on Android: dev/release E2E against real Android TTS/STT services.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2espeech";
const skip = skipReason();

for (const mode of ["dev", "release"]) {
  test(`a lith APK probes TTS/SpeechRecognizer and enforces strict onDeviceOnly through @lapisui/speech (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/speech-main.ts"), appId: APP, name: "E2ESpeech", mode });
    try {
      const manifest = execFileSync("aapt2", ["dump", "xmltree", "--file", "AndroidManifest.xml", built.apk], { encoding: "utf8" });
      for (const action of ["android.intent.action.TTS_SERVICE", "android.speech.RecognitionService"]) assert.ok(manifest.includes(action), `${action} is in <queries>`);
      installAndStart(built.apk, APP, {
        before: () => { adb("shell", "pm", "revoke", APP, "android.permission.RECORD_AUDIO"); },
      });
      const res = JSON.parse(waitLog(afterPrefix("speech "), "speech"));
      const ttsServices = shell("cmd", "package", "query-services", "-a", "android.intent.action.TTS_SERVICE");
      const sttServices = shell("cmd", "package", "query-services", "-a", "android.speech.RecognitionService");
      const hasTts = !/No services found/.test(ttsServices);
      console.log(`speech engine of this Android: ${hasTts ? ttsServices.match(/packageName=\S+/)?.[0] ?? ttsServices.trim() : "none"}; voices: ${res.voiceCount}; speak: ${res.speakCode}`);
      const hasStt = !/No services found/.test(sttServices);
      assert.deepEqual(res.permBefore, { microphone: "prompt", recognition: "not-required" });
      if (!hasTts) {
        assert.equal(res.voiceCount, 0);
        assert.equal(res.speakCode, "HARDWARE_UNAVAILABLE");
      } else assert.ok(res.voiceCount > 0, "an engine that Android has is seen, and has voices");
      if (!hasStt) {
        assert.equal(res.onDeviceCode, "ON_DEVICE_UNAVAILABLE", "onDeviceOnly fails closed with ON_DEVICE_UNAVAILABLE");
        assert.equal(res.cloudCode, "HARDWARE_UNAVAILABLE");
      }

      waitLog(ls => ls.includes("awaiting_mic_grant") || undefined, "awaiting_mic_grant");
      assert.equal(adb("shell", "pm", "grant", APP, "android.permission.RECORD_AUDIO").status, 0);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("perm_after "), "perm_after")), { microphone: "granted", recognition: "not-required" });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
