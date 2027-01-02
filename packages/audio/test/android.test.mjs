// @lapisui/audio + /record on Android: dev/release E2E against MediaPlayer, MediaSession, AudioManager, and MediaRecorder.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, apiLevel, answerPermission, buildApk, installAndStart, serveToApp, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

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

test("main program and Worker share one process-wide audio focus and MediaSession, and survive Worker termination", { skip }, async () => {
  const APP_W = "dev.typelith.e2eaudio.workers";
  const M1 = "/data/local/tmp/lith-audio-workers-1";
  const M2 = "/data/local/tmp/lith-audio-workers-2";
  const M3 = "/data/local/tmp/lith-audio-workers-3";
  const built = await buildApk({
    pkgDir: PKG,
    mainTs: join(PKG, "test/android/audio-workers-main.ts"),
    appId: APP_W,
    name: "E2EAudioWorkers",
    mode: "dev",
    extraFiles: { "audio-worker.ts": readFileSync(join(PKG, "test/android/audio-worker.ts"), "utf8") },
  });
  try {
    installAndStart(built.apk, APP_W, { before: () => shell("rm", "-f", M1, M2, M3) });
    const both = JSON.parse(waitLog(afterPrefix("both "), "both", { seconds: 60 }));
    assert.deepEqual(both, { main: "playing", worker: "playing" }, "program and Worker must both keep playing without stealing focus");

    const sess = shell("dumpsys", "media_session");
    const ownSessions = [...sess.matchAll(/package=dev\.typelith\.e2eaudio\.workers\b/g)];
    assert.equal(ownSessions.length, 1, `expected exactly one MediaSession for the process, got ${ownSessions.length}:\n${sess}`);
    assert.match(sess, /WorkerTrack/, `expected WorkerTrack metadata on the single MediaSession:\n${sess}`);
    assert.equal(adb("shell", "touch", M1).status, 0);

    const terminated = JSON.parse(waitLog(afterPrefix("terminated "), "terminated", { seconds: 30 }));
    assert.deepEqual(terminated, { main: "playing" }, "main player keeps playing after Worker termination");
    // A lock-screen button after the Worker that owned the session died must not crash and must drop the dead owner.
    shell("cmd", "media_session", "dispatch", "pause");
    spawnSync("sleep", ["1"]);
    assert.equal(adb("shell", "touch", M2).status, 0);

    waitLog(ls => ls.includes("closed") || undefined, "closed", { seconds: 30 });
    spawnSync("sleep", ["1"]);
    assert.doesNotMatch(focusStack(), /dev\.typelith\.e2eaudio\.workers\b/, "audio focus is abandoned once main closes and dead Worker is pruned");
    assert.equal(adb("shell", "touch", M3).status, 0);
    waitLog(ls => ls.includes("done") || undefined, "done");
  } finally {
    shell("rm", "-f", M1, M2, M3);
    stopApp(APP_W);
    built.cleanup();
  }
});

test("a recording of the program stays when a Worker makes its first one, and what an earlier process left goes", { skip }, async () => {
  const id = "dev.typelith.e2eaudio.recordings", cache = `/data/user/0/${id}/cache`;
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/recordings-main.ts"), appId: id, name: "E2ERecordings", mode: "release",
    extraFiles: { "recordings-worker.ts": readFileSync(join(PKG, "test/android/recordings-worker.ts"), "utf8") } });
  try {
    installAndStart(built.apk, id, { grant: ["android.permission.RECORD_AUDIO"], before: () => {
      const left = `${cache}/lith-rec-left.m4a`;
      const made = adb("shell", `su 0 sh -c 'echo left > ${left} && chcon $(stat -c %C ${cache}) ${left}'`);
      assert.equal(made.status, 0, made.stderr);
    } });
    const { size, read } = JSON.parse(waitLog(afterPrefix("kept "), "kept"));
    assert.ok(size > 0 && read === size, `the whole recording is read, got ${read} of ${size}`);
    const files = shell(`su 0 ls ${cache}`).split(/\s+/).filter(f => f.startsWith("lith-rec-"));
    assert.equal(files.length, 2, "one of the program and one of the Worker: " + files.join(" "));
    assert.ok(!files.includes("lith-rec-left.m4a"));
  } finally {
    stopApp(id);
    built.cleanup();
  }
});

test("a player that lost the focus for a moment keeps playing when it is started again", { skip }, async () => {
  const id = "dev.typelith.e2eaudio.focus";
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/focus-main.ts"), appId: id, name: "E2EFocus", mode: "release", ffi: true });
  try {
    installAndStart(built.apk, id);
    assert.deepEqual(JSON.parse(waitLog(afterPrefix("states "), "states")), ["playing", "paused", "playing"]);
  } finally {
    stopApp(id);
    built.cleanup();
  }
});
