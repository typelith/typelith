// on a device: a finger selects static text. The driver's own touches (`input motionevent`) go through the whole path: the
// Activity, the compositor and the UI thread. LITH_SHOTS=<dir> also writes what the screen shows at each step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { adb, buildApk, installAndStart, logLines, shell, skipReason, stopApp, until, waitLog } from "../../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APP = "dev.typelith.e2eselection";
const skip = skipReason();
/** Colours unlike the default theme: the overlay takes the program's theme. */
const THEME = `export default { colors: {
  bg: { light: "#f3f6f5", dark: "#0e1514" }, surface: { light: "#fbfcfc", dark: "#151e1d" }, popover: { light: "#ffffff", dark: "#1d2827" },
  sunken: { light: "#e9eeed", dark: "#0a100f" }, fg: { light: "#14201f", dark: "#e6eeec" }, "popover-fg": { light: "#14201f", dark: "#e6eeec" },
  border: { light: "#d3dddb", dark: "#283635" }, primary: { light: "#0b5e6b", dark: "#6fc7d6" }, ring: { light: "#0b5e6b", dark: "#6fc7d6" },
  accent: { light: "#e6ecea", dark: "#283635" },
} };\n`;
const sleep = seconds => spawnSync("sleep", [String(seconds)]);
const touch = (kind, x, y) => shell("input", "motionevent", kind, String(Math.round(x)), String(Math.round(y)));
const tap = (x, y) => shell("input", "tap", String(Math.round(x)), String(Math.round(y)));
/** [text, scroll position] the program last reported. */
const state = () => { const last = logLines().filter(l => l.startsWith("selected ")).at(-1); return last ? [JSON.parse(last.slice(9)).split("|")].map(p => [p.slice(0, -1).join("|"), Number(p.at(-1))])[0] : ["", 0]; };
const settled = (want, what) => until(() => { const s = state(); return want(s[0], s[1]) ? s : undefined; }, what + ": " + JSON.stringify(state()));
let shots = 0;
function shot(name) {
  const dir = process.env.LITH_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${String(++shots).padStart(2, "0")}-${name}.png`), spawnSync("adb", ["exec-out", "screencap", "-p"], { timeout: 60000, maxBuffer: 1 << 28 }).stdout);
}

test("a finger selects static text", { skip }, async () => {
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/touch-selection-main.tsx"), appId: APP, name: "E2ESelection", mode: "release", extraFiles: { "lith.theme.ts": THEME } });
  try {
    installAndStart(built.apk, APP, { before: () => shell("cmd", "locale", "set-app-locales", APP, "--locales", "zh-CN") });
    waitLog(lines => lines.includes("ready") || undefined, "ready");
    const places = new Map(logLines().filter(l => l.startsWith("place ")).map(l => { const [, name, ...n] = l.split(" "); return [name, n.map(Number)]; }));
    const dp = places.get("first")[4];
    const at = (name, dx, dy = 13) => { const [x, y] = places.get(name); return [(x + dx) * dp, (y + dy) * dp]; };
    sleep(1);

    // Long press: the word, both handles, then the bar.
    const word = at("first", 95);
    touch("DOWN", ...word);
    sleep(0.9);
    shot("held");
    touch("UP", ...word);
    const [first] = settled(t => t.length > 0, "a word was selected");
    assert.equal(first, "daemon");
    sleep(0.6);
    shot("word");

    // The end handle hangs under the word's end; into the second paragraph.
    const [fx, fy] = places.get("first");
    const grab = [word[0] + 42 * dp, word[1] + (13 + 11) * dp];
    touch("DOWN", ...grab);
    const target = at("second", 150, 13 + 24);
    for (let i = 1; i <= 6; i++) touch("MOVE", grab[0] + (target[0] - grab[0]) * i / 6, grab[1] + (target[1] - grab[1]) * i / 6);
    sleep(0.4);
    shot("dragging");
    touch("UP", ...target);
    const [across, top] = settled(t => t.includes("\n"), "the end reached the second paragraph");
    assert.ok(across.startsWith(first), across);
    assert.equal(top, 0, "a handle does not scroll the page");
    sleep(0.6);
    shot("two-paragraphs");

    // Select all takes the message, not the page. The bar is above the selection, centred on the column.
    const [, , width] = places.get("first"), barY = (fy - 8 - 24) * dp, middle = (fx + width / 2) * dp;
    tap(middle + 28 * dp, barY);
    const [all] = settled(t => t.endsWith("output.log"), "the whole message was selected");
    assert.ok(all.startsWith("重连之后"), all);
    sleep(0.6);
    shot("select-all");
    // Copy, alone in the bar now, ends the selection.
    tap(middle, barY);
    settled(t => t === "", "copy cleared the selection");
    shot("copied");

    // A tap elsewhere clears; a link follows a tap and not a long press.
    touch("DOWN", ...at("link", 30)); sleep(0.9); touch("UP", ...at("link", 30));
    settled(t => t.length > 0, "a long press on the link selects");
    assert.ok(!logLines().includes("click link"), "and does not follow it");
    sleep(0.6);
    shot("link");
    tap(...at("menu", 200, 60));
    settled(t => t === "", "a tap elsewhere clears");
    tap(...at("link", 30));
    waitLog(lines => lines.includes("click link") || undefined, "the click on the link");

    // An element with a long press of its own keeps it.
    touch("DOWN", ...at("menu", 60, 26)); sleep(0.9); touch("UP", ...at("menu", 60, 26));
    waitLog(lines => lines.includes("long menu") || undefined, "the element's long press");
    assert.equal(state()[0], "");

    // Two taps two seconds apart are no double tap. The tap elsewhere just before draws the last frame the first one knows of.
    const [x, y] = word.map(Math.round), [ex, ey] = at("menu", 200, 60).map(Math.round);
    shell(`input tap ${ex} ${ey}; input tap ${x} ${y}; sleep 2; input tap ${x} ${y}`);
    sleep(1);
    assert.equal(state()[0], "", "slow taps select nothing");

    // Held at the bottom edge the page scrolls and the selection grows.
    touch("DOWN", ...word); sleep(0.9);
    const size = shell("wm", "size").match(/(\d+)x(\d+)/), edge = [Number(size[1]) / 2, Number(size[2]) - 40];
    touch("MOVE", word[0], word[1] + 60); touch("MOVE", ...edge);
    // A frame scrolls by no more than 50 ms of it, however long it took: on a slow machine the finger stays longer.
    settled((t, y) => y > 200 && t.includes("条："), "the page scrolled under the finger");
    shot("edge-scroll");
    touch("UP", ...edge);
    sleep(0.6);
    const [, scrolled] = state();
    assert.ok(scrolled > 200);
    shot("after-scroll");

    // A swipe scrolls and keeps what is selected.
    const before = state()[0];
    shell("input", "swipe", "500", "800", "500", "1300", "150");
    settled((t, y) => y < scrolled, "a swipe scrolls");
    assert.equal(state()[0], before);
    sleep(1.2);
    shot("scrolled-back");

    shell("cmd", "uimode", "night", "yes");
    sleep(1.5);
    shot("dark");
  } finally {
    shell("cmd", "uimode", "night", "no");
    stopApp(APP);
    built.cleanup();
  }
});
