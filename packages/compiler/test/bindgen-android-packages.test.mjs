// The Android bindings that packages ship are what `lith bindgen android` writes today: bindgen/android/gen*.sh of each package runs into
// a directory of its own, and every file there is compared with the committed one. Needs no device.
//   source tools/platform-env/android-env.sh
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const LITH = resolve(import.meta.dirname, "../../.."), run = promisify(execFile);
// Whole paths: by them a change of a package's bindings finds this test (tools/gates/scope.mjs).
const GENERATED = [
  "packages/app/src/gen", "packages/audio/src/gen", "packages/background/src/gen", "packages/bindgen-android/test-support/src/gen",
  "packages/biometrics/src/gen", "packages/bluetooth/src/gen", "packages/browser/src/gen", "packages/calendar/src/gen", "packages/camera/src/gen",
  "packages/clipboard/src/gen", "packages/contacts/src/gen", "packages/device/src/gen", "packages/keychain/src/gen", "packages/location/src/gen",
  "packages/media-library/src/gen", "packages/nfc/src/gen", "packages/notifications/src/gen", "packages/passkeys/src/gen", "packages/picker/src/gen",
  "packages/play-billing/src/gen", "packages/sensors/src/gen", "packages/share/src/gen", "packages/shortcut/src/gen", "packages/speech/src/gen",
  "packages/video/src/gen",
];
const ready = process.env.ANDROID_HOME && [29, 35].every(api => existsSync(join(process.env.ANDROID_HOME, `platforms/android-${api}/android.jar`))) && !spawnSync("javac", ["-version"]).error;
const skip = ready ? false : "NOT RUN: needs ANDROID_HOME (with android-29 and android-35) and a JDK (source tools/platform-env/android-env.sh)";
/** The Android generated files of a directory (both `--ffi` and legacy `.jni.gen.ts` modules). */
const androidFiles = dir => readdirSync(dir).filter(f => /^(?:android|handler)(?:[-.].*)?\.gen\.ts$/.test(f)).sort();

test("every package with Android bindings is compared below", () => {
  const dirs = globSync(["packages/*/bindgen/android/gen*.sh", "packages/*/test-support/gen.sh"], { cwd: LITH })
    .map(f => f.replaceAll("\\", "/").replace(/\/bindgen\/android\/[^/]+$/, "/src/gen").replace(/\/gen\.sh$/, "/src/gen"));
  assert.deepEqual([...new Set(dirs)].sort(), GENERATED);
});

// each spends most of its time in one javac
describe("the Android bindings equal a regeneration", { concurrency: 4 }, () => {
  for (const generated of GENERATED) test(generated, { skip }, async () => {
    const pkg = join(LITH, generated, "../.."), where = existsSync(join(pkg, "bindgen/android")) ? "bindgen/android/" : "";
    using out = mkdtempDisposableSync(join(tmpdir(), "bindgen-android-"));
    for (const script of globSync(`${where}gen*.sh`, { cwd: pkg }).sort()) await run("bash", [join(pkg, script), out.path]);
    assert.deepEqual(androidFiles(out.path), androidFiles(join(LITH, generated)), "a module without a script");
    const again = `is not what the generator writes: run ${generated.replace("src/gen", where)}gen*.sh`;
    for (const file of androidFiles(out.path)) assert.equal(readFileSync(join(LITH, generated, file), "utf8"), readFileSync(join(out.path, file), "utf8"), `${generated}/${file} ${again}`);
  });
});
