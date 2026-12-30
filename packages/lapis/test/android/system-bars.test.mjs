// The system bars over a Lapis window: their icons follow the application's colors, both backgrounds let the interface through, and
// what pads itself with the safe area ends above the navigation bar. The flags are the window manager's own (dumpsys window).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, apiLevel, buildApk, installAndStart, logLines, shell, skipReason, stopApp, until, waitLog } from "../../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APP = "dev.typelith.e2ebars";
const skip = skipReason();
const THEME = `export default { colors: { bg: { light: "#f3f6f5", dark: "#0e1514" }, fg: { light: "#14201f", dark: "#e6eeec" }, primary: { light: "#0b5e6b", dark: "#6fc7d6" } } };\n`;
const NAVIGATION = { buttons: "com.android.internal.systemui.navbar.threebutton", gestures: "com.android.internal.systemui.navbar.gestural" };
const night = mode => shell("cmd", "uimode", "night", mode);
const navigation = mode => { shell("cmd", "overlay", "enable-exclusive", "--category", NAVIGATION[mode]); shell("sleep", "3"); };

/** What the window asks the bars to look like: "light" (dark icons on light colors), "dark", or a mixture. */
function appearance() {
  const dump = shell("dumpsys", "window", "windows"), at = dump.indexOf(`${APP}/lith.lapis.LapisActivity}:`);
  assert.ok(at >= 0, "the window is there");
  const attrs = dump.slice(dump.indexOf("mAttrs=", at), dump.indexOf("Requested w=", at)); // `apr=` since API 30, `vsysui=` before
  const bars = ["LIGHT_STATUS_BAR", "LIGHT_NAVIGATION_BAR"].filter(f => attrs.includes(f));
  return bars.length === 2 ? "light" : bars.length === 0 ? "dark" : bars[0];
}
const becomes = want => { until(() => appearance() === want || undefined, `the bars are ${want}`); };
/** The mean brightness of the navigation bar at the very bottom left, where nothing is, and of the Home button. */
function strip() {
  shell("sleep", "1");
  const { stdout: b } = spawnSync("adb", ["exec-out", "screencap"], { timeout: 60000, maxBuffer: 1 << 28 });
  const w = b.readUInt32LE(0), h = b.readUInt32LE(4), dp = Number(shell("wm", "density").match(/(\d+)/)[1]) / 160;
  const mean = (x, y) => { const at = b.length - w * h * 4 + (Math.round(y) * w + Math.round(x)) * 4; return (b[at] + b[at + 1] + b[at + 2]) / 3; };
  return { strip: mean(w * 0.02, h - 4), home: mean(w / 2, h - 24 * dp) };
}
/**
 * Android 15 lets the launcher draw the three buttons (a window named Taskbar). It gets the right appearance, but over an application
 * it paints them for the system's own scheme, so there they contrast only while both schemes agree.
 */
const launcherDraws = () => /Window\{\S+ u0 Taskbar\}/.test(shell("dumpsys", "window", "windows"));
function shot(name) {
  if (!process.env.LITH_SHOTS) return;
  mkdirSync(process.env.LITH_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LITH_SHOTS, `bars-${name}.png`), spawnSync("adb", ["exec-out", "screencap", "-p"], { timeout: 60000, maxBuffer: 1 << 28 }).stdout);
}

let old, built;
before(async () => {
  if (skip) return;
  // Before API 30 only root may switch the night mode from a shell.
  if (apiLevel < 30) { adb("root"); adb("wait-for-device"); }
  old = { night: /: (\w+)/.exec(night(""))?.[1] ?? "no", navigation: /\[x\] .*navbar\.gestural\b/.test(shell("cmd", "overlay", "list")) ? "gestures" : "buttons" };
  built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/system-bars-main.tsx"), appId: APP, name: "E2EBars", mode: "release", extraFiles: { "lith.theme.ts": THEME } });
});
after(() => {
  if (skip) return;
  stopApp(APP);
  night(old.night);
  navigation(old.navigation);
  built?.cleanup();
});

for (const mode of ["buttons", "gestures"]) {
  test(`the bars follow the system's scheme and the application's own, and the list ends above them (${mode})`, { skip }, () => {
    navigation(mode);
    night("no");
    installAndStart(built.apk, APP);
    waitLog(ls => ls.includes("ready") || undefined, "ready");
    const [width, height] = shell("wm", "size").match(/(\d+)x(\d+)/).slice(1).map(Number), dp = Number(shell("wm", "density").match(/(\d+)/)[1]) / 160;
    const last = () => logLines().filter(l => l.startsWith("last ")).at(-1)?.split(" ").map(Number);
    const readable = (scheme, agrees) => {
      const seen = strip(), side = scheme === "light" ? seen.strip > 180 : seen.strip < 75;
      assert.ok(side, `${scheme} strip: ${seen.strip}`);
      if (mode === "buttons" && (agrees || !launcherDraws())) assert.ok(Math.abs(seen.home - seen.strip) > 90, `the Home button ${seen.home} on ${seen.strip}`);
    };
    becomes("light");
    readable("light", true);
    shot(`${mode}-light`);

    const top = last()[5];
    assert.ok(top > 0, "the status bar is in the safe area");
    const press = scheme => {
      shell("input", "tap", String(Math.round(width / 2)), String(Math.round((top + 16 + 24) * dp)));
      waitLog(ls => ls.filter(l => l.startsWith("scheme ")).at(-1) === `scheme ${scheme}` || undefined, `scheme ${scheme}`);
    };
    press("dark"); // the system stays light
    becomes("dark");
    readable("dark", false);
    shot(`${mode}-app-dark`);
    night("yes");
    press("light"); // the system is dark now
    becomes("light");
    readable("light", false);
    shot(`${mode}-app-light`);
    press("system");
    becomes("dark");
    readable("dark", true);
    shot(`${mode}-dark`);

    for (let i = 0; i < 6; i++) shell("input", "swipe", String(width / 2), String(Math.round(height * 0.8)), String(width / 2), String(Math.round(height * 0.2)), "150");
    shell("sleep", "2");
    const [, bottom, , above] = last();
    assert.ok(above < height / dp - 1, "the navigation bar is in the safe area");
    assert.ok(bottom <= above && bottom > above - 40, `the last line ends at ${bottom}, the navigation bar begins at ${above}`);
    shot(`${mode}-end`);
  });
}
