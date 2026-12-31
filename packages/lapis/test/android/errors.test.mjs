// Errors of the runtime, refusals and panics of Rust become errors of the program on Android, whose archives are packed in the same way as
// the others but run nowhere else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildApk, installAndStart, logLines, skipReason, stopApp, waitLog } from "../../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(import.meta.dirname, "../.."), APP = "dev.typelith.e2eerrors";
const corpus = readFileSync(join(PKG, "../../tests/trace/own/errors-through-runtime/main.expected"), "utf8").trimEnd().split("\n");

for (const mode of ["dev", "release"]) {
  test(`a program catches the errors of the runtime (${mode})`, { skip: skipReason() }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/errors-main.ts"), appId: APP, name: "E2EErrors", mode });
    try {
      installAndStart(built.apk, APP);
      waitLog(lines => lines.some(line => line.startsWith("alive")) || undefined, "its last line");
      assert.deepEqual(logLines(), [...corpus, "panic Error: Rust panic at lith boundary", "refusal TypeError: lapis: unknown element kind 0", "alive 1"]);
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
