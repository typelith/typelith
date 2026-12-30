// What e2e.mjs does around the tests of an emulator, with a program in the place of adb: each file starts from the same state, what the
// file before left is named, and a red test keeps its screen and its log.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

const ADB = `#!/bin/sh
cd "$(dirname "$0")"
case "$*" in
  "shell getprop ro.product.cpu.abi") echo x86_64 ;;
  "shell getprop ro.build.version.sdk") echo 35 ;;
  "shell dumpsys lock_settings") [ -e pin ] && echo "CredentialType: PIN" || echo "CredentialType: NONE" ;;
  "shell locksettings clear --old 1234") rm pin ;;
  "shell dumpsys power") echo "mWakefulness=Awake" ;;
  "shell dumpsys window") echo "isKeyguardShowing=false" ;;
  "shell settings get global lith_test_file") cat file 2>/dev/null || echo null ;;
  "shell settings put global lith_test_file "*) echo "$6" > file ;;
  "exec-out screencap -p") printf screen ;;
  "logcat -d"*) echo "the log" ;;
esac
`;

test("a file finds the emulator as every other does, and a red test keeps what it saw", { skip: process.platform === "win32" && "a shell script stands in for adb" }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "android-state-"));
  const at = name => join(tmp.path, name), shots = at("shots");
  writeFileSync(at("adb"), ADB, { mode: 0o755 });
  writeFileSync(at("pin"), "");
  writeFileSync(at("file"), "packages/before/test/android.test.mjs\n");
  writeFileSync(at("one.test.mjs"), `import { test } from "node:test";
import { stopApp } from ${JSON.stringify(import.meta.resolve("../test-support/e2e.mjs"))};
test("green", () => stopApp("app"));
test("not / green", () => { try { throw Error("red"); } finally { stopApp("app"); } });
`);
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = () => spawnSync(process.execPath, ["--no-warnings", at("one.test.mjs")], { encoding: "utf8", env: { ...env, PATH: tmp.path + delimiter + env.PATH, ANDROID_SERIAL: "emulator-5554", LITH_SHOTS: shots } });
  const first = run();
  assert.match(first.stdout, /ANDROID STATE: a PIN, left by packages\/before\/test\/android\.test\.mjs/, first.stderr);
  assert.ok(!existsSync(at("pin")));
  assert.match(readFileSync(at("file"), "utf8"), /one\.test\.mjs$/m);
  assert.deepEqual(readdirSync(shots).sort(), ["red-one-not-green.log", "red-one-not-green.png"]);
  assert.equal(readFileSync(join(shots, "red-one-not-green.png"), "utf8"), "screen");
  assert.doesNotMatch(run().stdout, /ANDROID STATE/);
});
