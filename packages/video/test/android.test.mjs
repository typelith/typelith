import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, afterPrefix, buildApk, installAndStart, registerDriftTest, serveToApp, shell, skipReason, stopApp, waitLog, waitPixel } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2evideo";
registerDriftTest(test, assert, PKG);

const javac = process.env.JAVAC ?? "javac";
test("video surface, colour and transfer refusals on API 29–35", {
  skip: spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC or javac on PATH)",
}, t => {
  const out = mkdtempSync(join(tmpdir(), "lith-video-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(PKG, "test/android/java");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", [stubs, join(PKG, "../audio/test/android/java")].join(delimiter),
    join(stubs, "lith/lapis/VideoMain.java"),
    ...["LapisAudio", "MediaHttp", "LapisVideo"].map(name => resolve(PKG, "../../crates/lapis-host/android/lith/lapis/" + name + ".java"))], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, "lith.lapis.VideoMain"], { cwd: out, encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "video checked");
});

test("phone HLG decoding and display colour", {
  skip: "NOT RUN: real decoder support and screen colours require testing on physical phones.",
}, () => {});

function centre(expected, tolerance = 30) {
  let rgb;
  for (let i = 0; i < 12; i++) {
    rgb = waitPixel(.5, .5, expected, { seconds: .5 });
    if (expected.every((v, k) => Math.abs(rgb[k] - v) < tolerance)) return;
  }
  assert.fail(`expected ${expected} at centre of video, got ${rgb}`);
}

function press(key) {
  assert.equal(adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_" + key).status, 0);
}

for (const mode of ["dev", "release"]) {
  test(`Android MP4 seek and single-request fragmented playback retain the last frame (${mode})`, { skip: skipReason() }, async t => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/video-main.tsx"), appId: APP, name: "E2EVideo", mode,
      android: { cleartextMedia: ["127.0.0.1"] } });
    t.after(built.cleanup);
    const server = serveToApp(18087, join(PKG, "test/android/clip.mjs"));
    try {
      installAndStart(built.apk, APP);
      waitLog(ls => ls.includes("ready") || undefined, "ready");
      assert.doesNotMatch(shell("dumpsys", "package", APP), /android\.permission\.(CAMERA|RECORD_AUDIO)/);
      press("P");
      assert.match(waitLog(afterPrefix("other "), "other host"), /^SYSTEM_POLICY .*android\.cleartextMedia/);
      assert.match(waitLog(afterPrefix("redirect "), "redirect"), /^SYSTEM_POLICY .*android\.cleartextMedia/);
      assert.deepEqual(JSON.parse(waitLog(afterPrefix("connection "), "connection")), { encrypted: false });
      const { before, after, state, size } = JSON.parse(waitLog(afterPrefix("paused "), "pause"));
      assert.deepEqual(size, [64, 64]);
      assert.equal(state, "paused");
      assert.ok(after.position > before.position && after.position < 2);
      assert.ok(Math.abs(after.duration - 4) < .1 && after.buffered >= 0 && after.buffered <= 4);
      centre([255, 0, 0]);
      press("S");
      assert.equal(waitLog(afterPrefix("seek "), "seek"), "paused");
      centre([0, 0, 255]);
      press("R");
      assert.equal(waitLog(afterPrefix("end "), "end"), "ended");
      assert.equal(waitLog(afterPrefix("closed "), "close"), "HARDWARE_UNAVAILABLE");
      centre([0, 0, 0]);
      const refused = waitLog(afterPrefix("refused "), "wrong header", { seconds: 90 });
      assert.match(refused, /^INTERNAL media request failed \(HTTP 403\)$/);
      assert.doesNotMatch(refused, /wrong/);
      press("H");
      assert.equal(waitLog(afterPrefix("hlg "), "8-bit HLG playback"), "ended");
      centre([255, 58, 130], 7); // green would be 39 with BT.601 or 71 with BT.709
      for (const key of ["v", "b", "c"]) {
        const before = server.connections();
        press(key.toUpperCase());
        assert.equal(waitLog(afterPrefix("stream " + key + " "), "stream " + key), key === "c" ? "failed" : "ended");
        centre(key === "c" ? [255, 0, 0] : [0, 0, 255]);
        assert.equal(server.connections() - before, 1, "one request for " + key);
      }
    } finally {
      server.close();
      stopApp(APP);
    }
  });
}
