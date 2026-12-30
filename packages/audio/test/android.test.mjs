// @lapisui/audio + /record on Android: drift checks + dev/release E2E against MediaPlayer, MediaSession, AudioManager, and MediaRecorder.
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, apiLevel, answerPermission, buildApk, installAndStart, registerDriftTest, serveToApp, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eaudio";
const APP_REC = "dev.typelith.e2eaudiorec";
const skip = skipReason();
const INSPECTED = "/data/local/tmp/lith-audio-inspected";

function focusStack() {
  const audio = shell("dumpsys", "audio");
  const stack = /Audio Focus stack entries[^\n]*\n([\s\S]*?)^[ \t]*\r?\n/m.exec(audio);
  assert.ok(stack, "missing Audio Focus stack in dumpsys audio");
  return stack[1];
}

registerDriftTest(test, assert, PKG);
registerDriftTest(test, assert, PKG, { script: "bindgen/android/gen-record.sh", stem: "android-record" });

for (const mode of ["dev", "release"]) {
  test(`a lith APK plays audio and publishes MediaSession metadata with 0 mic permissions (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/audio-main.ts"), appId: APP, name: "E2EAudio", mode });
    const server = serveToApp(18081);
    try {
      installAndStart(built.apk, APP, { before: () => shell("rm", "-f", INSPECTED) });
      const pkgDump = shell("dumpsys", "package", APP);
      assert.doesNotMatch(pkgDump, /android\.permission\.RECORD_AUDIO/, "main @lapisui/audio APK must not request RECORD_AUDIO");

      // Android tries the https:// server again for half a minute before it gives up
      const network = JSON.parse(waitLog(afterPrefix("network "), "network", { seconds: 90 }));
      assert.equal(network.http?.[0], "SYSTEM_POLICY");
      assert.match(network.http[1], /unencrypted http/);
      assert.match(network.http[1], /android\.cleartextMedia/);
      assert.equal(network.https?.[0], "INTERNAL");
      assert.ok(server.connections() > 0, "the player reached the network for https://");

      assert.equal(JSON.parse(waitLog(afterPrefix("playing "), "playing")).connection, null);

      // Ground truth: real Android media_session shows our active session & NowPlaying metadata
      const sess = shell("dumpsys", "media_session");
      assert.match(sess, /LapisAudio/, `expected LapisAudio session in dumpsys media_session:\n${sess}`);
      assert.match(sess, /LithTrackE2E/, `expected LithTrackE2E metadata in dumpsys media_session:\n${sess}`);

      // The lock screen's and a headset's buttons reach the player.
      const state = () => /package=dev\.typelith\.e2eaudio\b[\s\S]*?state=PlaybackState \{state=(?:[A-Z]+\()?(\d)/.exec(shell("dumpsys", "media_session"))?.[1];
      assert.equal(state(), "3", "playing");
      assert.match(focusStack(), /dev\.typelith\.e2eaudio\b/, "the playing app has focus");
      shell("cmd", "media_session", "dispatch", "pause");
      spawnSync("sleep", ["1"]);
      assert.equal(state(), "2", "paused by the system's button");

      const paused = JSON.parse(waitLog(afterPrefix("paused "), "paused"));
      assert.deepEqual(paused, { badSeek: "UNSUPPORTED_OPTION", seen: ["paused", "playing", "paused"], status: "paused" }, "the application is told of the system's pause");

      const { initial, before, changed, after, status } = JSON.parse(waitLog(afterPrefix("progress "), "progress"));
      assert.deepEqual([initial, before.track, changed, after.track, status], [0, 0, 1, 1, "playing"]);
      assert.ok(Math.abs(before.duration - 15) < .1 && Math.abs(before.position - 1.5) < .3, JSON.stringify(before));
      assert.ok(Math.abs(after.duration - 3) < .1 && after.position >= 0 && after.position < 3, JSON.stringify(after));
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("ended "), "ended", { seconds: 30 })), { seen: ["playing", "ended"] }, "Android tells the end of what it played (API " + apiLevel + ")");
      assert.equal(state(), "2", "what has ended does not show as playing");
      assert.doesNotMatch(focusStack(), /dev\.typelith\.e2eaudio\b/, "the focus is given back");
      assert.equal(adb("shell", "touch", INSPECTED).status, 0);

      const closed = JSON.parse(waitLog(afterPrefix("closed "), "closed"));
      assert.deepEqual(closed, { afterClose: "HARDWARE_UNAVAILABLE" });
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      shell("rm", "-f", INSPECTED);
      server.close();
      stopApp(APP);
      built.cleanup();
    }
  });

  test(`a lith APK records real audio through isolated @lapisui/audio/record (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/audio-record-main.ts"), appId: APP_REC, name: "E2EAudioRec", mode });
    try {
      adb("uninstall", APP_REC);
      installAndStart(built.apk, APP_REC);
      const before = JSON.parse(waitLog(afterPrefix("before "), "before"));
      assert.deepEqual(before, { permBefore: "prompt", pcmCode: "NOT_IMPLEMENTED" });

      answerPermission(true); // record() asks

      // Each encoder has its own sampling rates; and the bytes are read after the recorder was closed.
      for (const [mime, container] of [["audio/mp4", /^....ftyp/s], ["audio/3gpp", /^....ftyp/s], ["audio/ogg", /^OggS/]]) {
        const rec = JSON.parse(waitLog(afterPrefix(`recorded ${mime} `), mime));
        assert.equal(rec.mime, mime);
        assert.ok(rec.size > 0 && rec.totalBytes === rec.size, `the whole ${mime} recording is read, got ${JSON.stringify(rec)}`);
        assert.match(rec.head, container);
      }
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP_REC);
      built.cleanup();
    }
  });
}
