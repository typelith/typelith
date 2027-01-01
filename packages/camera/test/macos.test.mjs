// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { auditLibraries, auditSymbols, coreReasons } from "../../../tools/darwin/privacy.mjs";

const skip = process.platform !== "darwin" && "requires macOS";

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "camera-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("synthetic samples reach a headless Metal slot until its preview is detached", { skip }, t => {
  const probe = join(workspace(t), "frames");
  execFileSync("xcrun", ["clang", "-mmacosx-version-min=14.0", "-fobjc-arc", "-fblocks", "-Wall", "-Werror",
    "-Iinclude", "-Inative", resolve(import.meta.dirname, "macos/frames.m"), "native/darwin_presenter.m", "native/external_texture.m",
    ...["Foundation", "AVFoundation", "CoreMedia", "CoreVideo", "CoreGraphics", "IOSurface", "Metal", "QuartzCore"].flatMap(f => ["-framework", f]),
    "-o", probe], { cwd: resolve(import.meta.dirname, "../../../crates/lapis-host"), timeout: 60000 });
  assert.equal(execFileSync(probe, [resolve(import.meta.dirname, "../../../crates/lapis-gpu/shaders/metal/lithui.metal")], { encoding: "utf8", timeout: 20000 }).trim(), "two samples, one release");
});

function build(t, main, flags = []) {
  const dir = workspace(t);
  const config = join(dir, "tsconfig.json");
  writeFileSync(config, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"], customConditions: ["typelith", "lith"], module: "nodenext",
      jsx: "react-jsx", jsxImportSource: "@lapisui/core", allowImportingTsExtensions: true, noEmit: true },
    files: [main],
  }));
  const exe = join(dir, "probe");
  const requirements = join(dir, "requirements.json");
  execFileSync(nativeLith(), ["build", ...flags, "--jobs", "4", "--project", config, "--requirements", requirements, "-o", exe], { timeout: 600000 });
  const needs = JSON.parse(readFileSync(requirements, "utf8"));
  auditLibraries(execFileSync("otool", ["-L", exe], { encoding: "utf8" }), needs);
  auditSymbols(execFileSync("llvm-nm", ["-u", exe], { encoding: "utf8" }), "aarch64-apple-darwin", coreReasons, needs);
  return exe;
}

test("permission query, missing usage description and closed leases exit without a device", { skip, timeout: 660000 }, t => {
  const exe = build(t, resolve(import.meta.dirname, "macos/main.ts"));
  const [permission, ...lines] = execFileSync(exe, { encoding: "utf8", timeout: 30000 }).trim().split("\n");
  assert.match(permission, /^(prompt|denied|granted)$/);
  assert.deepEqual(lines, ["BUNDLE_REQUIRED", "HARDWARE_UNAVAILABLE", "UNSUPPORTED_OPTION", "UNSUPPORTED_OPTION", "INTERNAL", "INTERNAL", "INTERNAL", "closed"]);
});

test("the interactive camera program links in release mode", { skip, timeout: 660000 }, t => {
  const exe = build(t, resolve(import.meta.dirname, "macos/manual.tsx"), ["--release"]);
  assert.match(execFileSync("otool", ["-L", exe], { encoding: "utf8" }), /AVFoundation\.framework/);
});

test("a Lapis program without camera imports links without AVFoundation", { skip, timeout: 660000 }, t => {
  const exe = build(t, resolve(import.meta.dirname, "macos/without-camera.ts"));
  assert.doesNotMatch(execFileSync("otool", ["-L", exe], { encoding: "utf8" }), /AVFoundation\.framework/);
});

test("real camera permission, preview, capture, scan and interruption", {
  skip: skip || "NOT RUN: real camera access requires a person with a camera and an application bundle",
}, () => assert.fail("run macos/manual.tsx by hand"));
