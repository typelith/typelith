import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { decodePng } from "../../compiler/src/driver/inspector/png.ts";
import { find, build, buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";
import { avSkip, media } from "../../../tests/linux-env/av.mjs";
import { handle } from "./android/clip.mjs";

test("Linux player exposes refusals on both rejections and failed playback", { skip: avSkip("cc") }, async t => {
  const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/refusals.ts", mode: "dev" });
  t.after(built.cleanup);
  assert.equal(built.status, 0, built.messages.join(""));
  const fake = join(built.dir, "fake.so");
  execFileSync("cc", ["-shared", "-fPIC", resolve(import.meta.dirname, "../../../crates/lapis-av/tests/fake.c"), "-o", fake]);
  renameSync(fake, join(built.dir, "liblapis_av.so"));
  for (const mode of "UXPAWQZ") writeFileSync(join(built.dir, mode), mode);
  const out = execFileSync(built.exe, [built.dir], { encoding: "utf8", timeout: 15000,
    env: { ...process.env, PULSE_SERVER: "unix:/nonexistent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent" } });
  assert.match(out, /refusals checked/);
});

test("X11 MP4 seek, long stream pause and retained frames after end or disconnect", { skip: avSkip("Xvfb") }, async t => {
  const lith = resolve(import.meta.dirname, "../../..");
  const dir = mkdtempSync(join(import.meta.dirname, ".e2e-video-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(import.meta.dirname, "linux/main.ts"), join(dir, "main.ts"));
  const exe = await build(dir, lith, "dev", "video", { extends: join(lith, "tests/lapis-probe/tsconfig.trace.json") });
  const requests = [];
  const m = await media(t, exe, (req, res) => {
    if (req.url !== "/clip") requests.push(req.url);
    return handle(req, res);
  }, 65000); // includes a real 31-second pause
  if (!m) return;
  await m.session.startXvfb(find("Xvfb"));
  Object.assign(m.session.env, { LITH_UI_WINDOW: "1", LITH_UI_GPU: "0", LITH_LINUX_DISPLAY: "x11", PULSE_SERVER: "unix:/nonexistent" });
  const files = ["red.png", "blue.png", "ended.png", "failed.png"].map(name => join(dir, name));
  assert.match(await m.run(...files), /ended/);
  assert.deepEqual(requests, ["/live?start=90", "/live?start=90", "/cut"]);
  const seen = files.map(file => {
    const { data, w, h } = decodePng(readFileSync(file));
    const at = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
    return [...data.subarray(at, at + 3)];
  });
  for (const [i, rgb] of seen.entries()) {
    const channel = i === 0 || i === 3 ? 0 : 2;
    assert.ok(rgb.every((v, k) => Math.abs(v - (k === channel ? 255 : 0)) < 30), files[i] + ": " + JSON.stringify(seen));
  }
});
