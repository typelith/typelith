// What the user sees and presses in a notice, for the tests on an Android emulator.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findUiCenter, shell } from "../../bindgen-android/test-support/e2e.mjs";

export function screenshot(name) {
  if (!process.env.LITH_SHOTS) return;
  mkdirSync(process.env.LITH_SHOTS, { recursive: true });
  writeFileSync(join(process.env.LITH_SHOTS, name + ".png"), spawnSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }).stdout);
}
export const tap = at => shell("input", "tap", String(at.x), String(at.y));

/** Finds `pattern` on the screen; while it is not there, unfolds the notice with this title by its arrow. */
export function findInNotice(title, pattern) {
  let found = findUiCenter(pattern, 2);
  for (let i = 0; i < 4 && !found; i++) {
    const notice = findUiCenter(new RegExp(`<node[^>]*text="${title}"[^>]*>`), 5);
    const arrows = [...(notice?.ui ?? "").matchAll(/<node[^>]*resource-id="android:id\/expand_button"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)]
      .map(m => ({ x: (Number(m[1]) + Number(m[3])) >> 1, y: (Number(m[2]) + Number(m[4])) >> 1 }))
      .sort((a, b) => Math.abs(a.y - notice.y) - Math.abs(b.y - notice.y));
    if (arrows[0]) tap(arrows[0]);
    shell("sleep", "1");
    found = findUiCenter(pattern, 2);
  }
  return found;
}
