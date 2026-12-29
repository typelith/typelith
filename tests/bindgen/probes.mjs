import { parseIr } from "../../packages/compiler/src/bindgen/ir.ts";
import { reachable } from "../../packages/compiler/src/bindgen/closure.ts";
import { emitTs, RUNTIME_FILES, vendoredRuntime } from "../../packages/compiler/src/bindgen/emit-ts.ts";
import { emitJni } from "../../packages/compiler/src/bindgen/jvm/jni-emit.ts";
import { lowerJvm } from "../../packages/compiler/src/bindgen/jvm/jvm-lower.ts";
import { readClasses } from "../../packages/compiler/src/bindgen/jvm/jvm-class.ts";
import { readWinmd } from "../../packages/compiler/src/bindgen/windows/winmd-read.ts";
import { emitWinRtTable, lowerWinmd } from "../../packages/compiler/src/bindgen/windows/winmd-lower.ts";
import { writeWinmd } from "./winmd/winmd-writer.mjs";
import { NOTIFICATIONS, STORAGE, WIN32_SHELL } from "./winmd/fixtures.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import hashes from "./sha256.json" with { type: "json" };

/** Node runs the generated modules with their types stripped: the runtime imports name the .ts files. */
export const asTs = (text) => text.replace(/(from "\.\/(?:runtime\/)?[a-z-]+)\.js"/g, '$1.ts"');
/** The runtime/ directory standalone output carries, written into `dir`. */
export function writeRuntime(dir) {
  mkdirSync(join(dir, "runtime"), { recursive: true });
  for (const f of RUNTIME_FILES) {
    const source = readFileSync(join(import.meta.dirname, "../../packages/compiler/src/bindgen", f), "utf8");
    writeFileSync(join(dir, "runtime", f), asTs(vendoredRuntime(source)));
  }
}

export function verify(path, text) {
  const actual = createHash("sha256").update(text).digest("hex");
  if (actual !== hashes[path]) {
    const file = join(mkdtempSync(join(tmpdir(), "bindgen-drift-")), basename(path));
    writeFileSync(file, text);
    assert.equal(actual, hashes[path], path + " drifted, inspect " + file);
  }
  return text;
}

export const androidProbes = [
  { file: "sdk.jar", module: "android", roots: ["VibratorManager", "Vibrator", "VibrationEffect"] },
  { file: "sensors.aar", module: "sensors", roots: ["Sensors", "Store", "Registry", "defaultStore", "warmUp"] },
];
export function androidProbe(p, roots = p.roots) {
  const lowered = lowerJvm(readClasses(readFileSync(join(import.meta.dirname, "android", p.file)), p.file), p.module);
  const closure = reachable(parseIr(lowered.doc), roots);
  return { ts: emitTs(closure, roots), jni: emitJni(closure, roots), skipped: lowered.skipped, notes: lowered.notes, ir: closure.ir };
}

export const windowsProbes = [
  { fixture: NOTIFICATIONS, module: "notifications", roots: ["Windows.UI.Notifications.ToastNotificationManager", "ToastNotification"] },
  { fixture: STORAGE, module: "storage", roots: ["FileOpenPicker", "Windows.Storage.StorageFile"] },
  { fixture: WIN32_SHELL, module: "shell", roots: ["FileOpenDialog", "Windows.Win32.UI.Shell.FileSaveDialog", "TaskbarList=ITaskbarList3"] },
];
export function windowsProbe(p) {
  const l = lowerWinmd([readWinmd(writeWinmd(p.fixture))], p.roots, p.module);
  const closure = reachable(parseIr(l.doc), l.roots);
  return { ts: emitTs(closure, l.roots), table: emitWinRtTable(l, new Set(closure.decls.map((d) => d.name)), p.module, l.roots) };
}
