// @requires-archives
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const skip = process.platform === "darwin" ? false : "requires macOS";
for (const mode of ["dev", "release"]) {
  test("private file keychain, concurrent creation and exit (" + mode + ")", { skip }, () => {
    const dir = mkdtempSync(join(tmpdir(), "keychain-program-"));
    try {
      const exe = join(dir, "probe");
      buildProgram(["--project", join(import.meta.dirname, "macos/tsconfig.json"), "--" + mode, "--jobs", "4", "-o", exe]);
      assert.equal(runProgram(exe), "ok\n");

      // Execute the binary directly. Only the bundle lookup needs the application layout.
      const contents = join(dir, "Probe.app", "Contents");
      mkdirSync(join(contents, "MacOS"), { recursive: true });
      writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
        <key>CFBundleExecutable</key><string>probe</string>
        <key>CFBundleIdentifier</key><string>org.lapis.test.keychain</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        </dict></plist>`);
      const bundled = join(contents, "MacOS", "probe");
      renameSync(exe, bundled);
      assert.equal(runProgram(bundled, ["bundle"]), "bundle\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const [name, entry, reason] of [
  ["Touch ID cancellation and credential access", join(import.meta.dirname, "macos/touch-id.ts"),
    "NOT RUN: Touch ID requires a person to cancel and approve prompts"],
  ["signing after an application update", join(import.meta.dirname, "macos/access-list.ts"),
    "NOT RUN: keychain access requires a person to approve the updated application"],
]) test(name, { skip }, t => {
  const dir = mkdtempSync(join(tmpdir(), "keychain-prompt-"));
  try {
    const config = join(dir, "tsconfig.json");
    writeFileSync(config, JSON.stringify({
      extends: join(import.meta.dirname, "macos/tsconfig.json"),
      files: [entry],
    }));
    buildProgram(["--project", config, "--dev", "--jobs", "4", "-o", join(dir, "prompt")]);
    t.skip(reason);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
