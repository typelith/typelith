// The status of a player on Android: the firmware's LapisAudio on a plain JVM (no device; needs a JDK: JAVAC, or javac on the PATH), and the
// host module over a stubbed LapisAudio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

function runJava(t, main) {
  const out = mkdtempSync(join(tmpdir(), "lith-audio-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(import.meta.dirname, "android/java");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, `lith/lapis/${main}.java`),
    ...["LapisAudio", "MediaHttp"].map(name => resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/" + name + ".java"))], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, `lith.lapis.${main}`], { cwd: out, encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim().split("\n");
}

test("HTTP media checks the whole DNS answer, names and every redirect", { skip }, t => {
  assert.deepEqual(runJava(t, "MediaHttpMain"), ["checked"]);
});

test("two framework players, requests, session actions, preparation races and release", { skip }, t => {
  assert.deepEqual(runJava(t, "AudioQueueMain"), ["queue complete"]);
});

test("a player that has played to the end no longer shows as playing and gives the audio focus back", { skip }, t => {
  assert.deepEqual(runJava(t, "AudioEndMain"), ["playing: session 3 focus true", "ended: session 2 focus false", "again: session 3 focus true"]);
});

test("a watch is told what the application, the system and the player itself do, and the last status is what the player does", { skip }, t => {
  assert.deepEqual(runJava(t, "AudioStatusMain"), [
    "watched: paused",
    "refused true paused",
    "refused: ",
    "play and seek: playing",
    "system pause: paused",
    "system play: playing",
    "focus lost: paused",
    "play, unplugged: playing paused",
    "play, end, pause: playing ended",
    "seek after the end: paused",
    "play, an earlier end arrives: playing",
    "after late end paused focus true",
    "pause: paused",
    "at once: plays false, status paused, session 2",
    "at once: playing paused",
    "cannot start: INTERNAL:java.lang.IllegalStateException: start, status paused, focus false",
    "failed:INTERNAL:MediaPlayer error what=100 extra=0 again INTERNAL:MediaPlayer error what=100 extra=0",
    "failed: playing failed=INTERNAL:MediaPlayer error what=100 extra=0",
    "closed: HARDWARE_UNAVAILABLE:player is closed watch 0",
    "watch over: paused",
    "listeners kept 0",
    "focus held false",
  ]);
});

test("status() and changes() of a player, and what closing it ends", async () => {
  const state = { status: "paused", watches: new Map(), next: 0 };
  const { openAudioPlayer } = await importWithStubs(new URL("../src/host/android.ts", import.meta.url), {
    "@typelith/bindgen-android": `export const androidApplication = () => () => ({}), createAndroidBinding = () => ({});`,
    "../gen/android.jni.gen.js": `export const JNI_TABLE = "{}";`,
    "../gen/android.gen.js": `export const Context = {}, LapisContext = {}, installTransport = () => {};
      export const LapisAudio = {
        openAudioPlayer(app, url, headers, done) { state.request = [url, headers]; done(1); },
        progress: () => state.snapshot,
        setNext(id, url, headers, done) { state.request = [url, headers]; done(); },
        watchTracks(id, told) { state.track = told; told(0); return 40; },
        watchCommands(id, told) { state.commands = told; return 41; },
        playerStatus: () => state.status,
        play: () => state.error,
        watchPlayer(id, told) { state.watches.set(++state.next, told); told("paused"); return state.next; },
        unwatchPlayer(id, watch) { state.watches.delete(watch); },
        closePlayer() {},
      };`,
  }, state);
  for (const headers of [{ "": "secret" }, { "bad\r": "secret" }, { "bad\n": "secret" }, { name: "secret\n" }, { name: "secret\r" }]) {
    await assert.rejects(openAudioPlayer({ url: "a", headers }), e => e.code === "UNSUPPORTED_OPTION" && !e.message.includes("secret"));
  }
  assert.equal(state.request, undefined);
  const headers = { Authorization: "example" };
  const player = await openAudioPlayer({ url: "a", headers });
  assert.deepEqual(state.request, ["a", new Map([["Authorization", "example"]])]);
  await assert.rejects(player.setNext({ url: "b", headers: { "": "x" } }), { code: "UNSUPPORTED_OPTION" });
  await player.setNext({ url: "b", headers });
  assert.deepEqual(state.request, ["b", new Map([["Authorization", "example"]])]);
  await player.setNext(null);
  assert.deepEqual(state.request, [undefined, undefined]);
  state.snapshot = [250, -1, 400, 0, 0];
  assert.equal(player.connection(), null);
  state.snapshot[4] = 1;
  assert.deepEqual(player.connection(), { encrypted: false });
  state.snapshot[4] = 2;
  assert.deepEqual(player.connection(), { encrypted: true });
  assert.deepEqual(await player.progress(), { position: .25, duration: null, buffered: .4, track: 0 });
  const tracks = player.tracks()[Symbol.asyncIterator](), commands = player.commands()[Symbol.asyncIterator]();
  assert.equal((await tracks.next()).value, 0);
  state.track(1);
  state.track(2);
  assert.equal((await tracks.next()).value, 2);
  state.commands("next");
  state.commands("previous");
  assert.equal((await commands.next()).value, "next");
  assert.equal((await commands.next()).value, "previous");
  state.commands("next");
  assert.deepEqual(await player.status(), { state: "paused" });
  state.status = "failed:INTERNAL:MediaPlayer error what=1";
  assert.deepEqual(await player.status(), { state: "failed", code: "INTERNAL", message: "MediaPlayer error what=1" });
  state.error = "TIMED_OUT:media read";
  state.status = "failed:" + state.error;
  await assert.rejects(player.play(), { code: "TIMED_OUT" });
  assert.deepEqual(await player.status(), { state: "failed", code: "TIMED_OUT", message: "media read" });

  const one = player.changes()[Symbol.asyncIterator](), two = player.changes()[Symbol.asyncIterator]();
  assert.deepEqual((await one.next()).value, { state: "paused" });
  for (const told of state.watches.values()) { told("playing"); told("failed", "SYSTEM_POLICY:a: b"); }
  assert.deepEqual((await one.next()).value, { state: "failed", code: "SYSTEM_POLICY", message: "a: b" });
  assert.deepEqual((await two.next()).value, { state: "failed", code: "SYSTEM_POLICY", message: "a: b" }, "only the last one is kept");
  for (const transfer of ["pq", "hlg"]) {
    const message = "HDR (" + transfer.toUpperCase() + ") video is not supported";
    state.error = "UNSUPPORTED_OPTION\ttransfer\t\t\t\t" + transfer + "\t1920\t1080:" + message;
    state.status = "failed:" + state.error;
    const expected = { code: "UNSUPPORTED_OPTION", message, unsupportedMedia: { reason: "transfer", transfer, width: 1920, height: 1080 } };
    await assert.rejects(player.play(), expected);
    assert.deepEqual(await player.status(), { state: "failed", ...expected });
    for (const told of state.watches.values()) told("failed", state.error);
    assert.deepEqual((await one.next()).value, { state: "failed", ...expected });
  }
  await two.return();
  assert.equal(state.watches.size, 1);

  const waiting = one.next();
  await player.close();
  assert.deepEqual(await waiting, { done: true, value: undefined });
  assert.equal(state.watches.size, 0);
  for (const reader of [tracks, commands]) assert.equal((await reader.next()).done, true);
  for (const fn of [() => player.tracks(), () => player.commands()]) assert.throws(fn, { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.setNext(null), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.progress(), { code: "HARDWARE_UNAVAILABLE" });
  assert.throws(() => player.connection(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.status(), { code: "HARDWARE_UNAVAILABLE" });
  assert.throws(() => player.changes(), { code: "HARDWARE_UNAVAILABLE" });
});

// An emulator records with 44100 for every encoder all the same, so its test does not show this.
test("each recording format asks for a rate and a bit rate that its encoder has (LH-50)", { skip }, t => {
  assert.deepEqual(runJava(t, "RecordFormatsMain"), [
    "audio/mp4: encoder 3, rate 44100, bits 96000", // AAC
    "audio/3gpp: encoder 1, rate 8000, bits 12200", // AMR-NB has this rate alone
    "audio/ogg: encoder 7, rate 48000, bits 96000", // Opus has 8000, 12000, 16000, 24000 and 48000
  ]);
});
