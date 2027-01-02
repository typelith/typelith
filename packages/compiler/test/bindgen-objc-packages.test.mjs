// The Objective-C bindings that packages ship are what `lith bindgen objc --ffi` writes today: bindgen/darwin/gen-objc.sh of
// each package runs into a temporary directory, and its macos.gen.ts is compared with the committed one. Needs macOS and its SDK.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { globSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const LITH = resolve(import.meta.dirname, "../../.."), run = promisify(execFile);
// Whole paths: by them a change of a package's bindings finds this test (tools/gates/scope.mjs).
const GENERATED = [
  "packages/app/src/gen", "packages/biometrics/src/gen", "packages/bluetooth/src/gen", "packages/calendar/src/gen",
  "packages/camera/src/gen", "packages/contacts/src/gen", "packages/device/src/gen", "packages/location/src/gen",
  "packages/notifications/src/gen", "packages/picker/src/gen", "packages/speech/src/gen",
];
const skip = process.platform === "darwin" ? false : "NOT RUN: requires macOS and the macOS SDK";

test("every package with Objective-C bindings is compared below", () => {
  const found = globSync("packages/*/bindgen/darwin/gen-objc.sh", { cwd: LITH })
    .map(f => f.replaceAll("\\", "/").replace(/\/bindgen\/darwin\/gen-objc\.sh$/, "/src/gen")).sort();
  assert.deepEqual(found, GENERATED);
});

describe("the Objective-C bindings equal a regeneration", { concurrency: 4 }, () => {
  for (const generated of GENERATED) test(generated, { skip }, async () => {
    const pkg = join(LITH, generated, "../..");
    using out = mkdtempDisposableSync(join(tmpdir(), "bindgen-objc-"));
    const env = { ...process.env, LITH: nativeLith() };
    await run("sh", [join(pkg, "bindgen/darwin/gen-objc.sh"), out.path], { env, maxBuffer: 16 * 1024 * 1024 });
    const again = `is not what the generator writes: run ${generated.replace("src/gen", "bindgen/darwin/gen-objc.sh")}`;
    assert.equal(readFileSync(join(LITH, generated, "macos.gen.ts"), "utf8"), readFileSync(join(out.path, "src/gen/macos.gen.ts"), "utf8"),
      `${generated}/macos.gen.ts ${again}`);
  });
});
