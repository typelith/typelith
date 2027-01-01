import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { synthesize, auditLibraries, auditSymbols, auditUsageStrings, coreReasons, explainedIn, validateProfile } from "./privacy.mjs";
import { sidecars } from "./sidecars.mjs";

const target = "aarch64-apple-ios";
test("merge required reasons by category, restricted to selected targets", () => {
  const uses = [...coreReasons, ...coreReasons, { ...coreReasons[0], targets: ["aarch64-apple-darwin"] }];
  const manifest = synthesize(target, uses);
  assert.equal(manifest.NSPrivacyAccessedAPITypes.length, 2);
  assert.equal(JSON.stringify(manifest).match(/C617.1/g).length, 1);
  assert.throws(() => synthesize(target, [{ ...uses[0], reason: "35F9.1" }]));
  assert.throws(() => synthesize(target, [{ ...uses[0], purpose: "" }]));
});
test("sensitive imports and undeclared clock and timestamp use fail closed", () => {
  for (const symbol of ["_swift_retain", "_OBJC_CLASS_$_AVCaptureSession", "_CFPreferencesCopyAppValue",
    "_OBJC_CLASS_$_CLLocationManager", "_OBJC_CLASS_$_NSUserDefaults", "_stat", "_mach_absolute_time"]) {
    assert.throws(() => auditSymbols("  U " + symbol, target, []), /unauthorized/);
  }
  auditSymbols("  U _stat\n U _mach_absolute_time\n U _CVMetalTextureCacheCreate", target, coreReasons);
});
test("device profile must match mode, team, application, expiration and entitlements", () => {
  const profile = { ExpirationDate: "2099-01-01", TeamIdentifier: ["ABC"], ProvisionedDevices: ["dev"],
    Entitlements: { "application-identifier": "ABC.net.test.*", "get-task-allow": true } };
  assert.throws(() => validateProfile(profile, "development", "net.wrong", {}));
  assert.throws(() => validateProfile(profile, "distribution", "net.test.app", {}));
  assert.throws(() => validateProfile(profile, "development", "net.test.app", { arbitrary: true }));
  assert.equal(validateProfile(profile, "development", "net.test.app", {})["application-identifier"], "ABC.net.test.app");
});

test("reject unapproved platform bundles and preserve app-level reasons", () => {
  assert.throws(() => synthesize("other", coreReasons));
  assert.throws(() => synthesize(target, [{ ...coreReasons[0], targets: ["other"] }]));
  const app = { owner: "app", category: "DiskSpace", reason: "E174.1", purpose: "check-before-write", targets: [target] };
  assert.throws(() => auditSymbols(" U _statfs", target, coreReasons));
  auditSymbols(" U _statfs", target, [...coreReasons, app]);
  assert.throws(() => auditSymbols(" U _statfs", target + "-sim", [...coreReasons, app]));
});

test("a declared framework and Swift modules pass the audit; an undeclared one does not", () => {
  const needs = { frameworks: ["UserNotifications"], swiftSources: ["x.gen.swift"] };
  const mac = "aarch64-apple-darwin";
  auditSymbols("  U _swift_retain\n U _OBJC_CLASS_$_UNUserNotificationCenter", mac, [], needs);
  assert.throws(() => auditSymbols("  U _OBJC_CLASS_$_CNContactStore", mac, [], needs), /unauthorized/);
  assert.throws(() => auditSymbols("  U _swift_retain", mac, [], { frameworks: ["UserNotifications"] }), /unauthorized/);
  const lines = "exe:\n\t/System/Library/Frameworks/UserNotifications.framework/Versions/A/UserNotifications (x)\n\t/usr/lib/swift/libswiftCore.dylib (x)";
  auditLibraries(lines, needs);
  assert.throws(() => auditLibraries(lines, { swiftSources: ["x"] }), /UserNotifications/);
  assert.throws(() => auditLibraries(lines, { frameworks: ["UserNotifications"] }), /libswiftCore/);
  assert.throws(() => auditUsageStrings({}, { frameworks: ["Contacts"] }), /NSContactsUsageDescription/);
  auditUsageStrings({ NSContactsUsageDescription: "why" }, { frameworks: ["Contacts", "UserNotifications"] });
});

test("only the dedicated macOS camera archive can offer video capture without an app declaration", () => {
  const mac = "aarch64-apple-darwin", camera = ["lith:native:camera"];
  const needs = { frameworks: ["AVFoundation"] };
  const video = " U _AVMediaTypeVideo\n U _OBJC_CLASS_$_AVCaptureSession";
  auditSymbols(video, mac, [], {}, camera);
  auditSymbols(video, mac, [], needs);
  assert.throws(() => auditSymbols(video, mac, []), /unauthorized/);
  assert.throws(() => auditSymbols(video, target, [], {}, camera), /unauthorized/);
  assert.throws(() => auditSymbols(video, mac, [], {}, [...camera, "lith:native:lapis"]), /unauthorized/);
  assert.throws(() => auditSymbols(" U _OBJC_CLASS_$_AVAudioRecorder", mac, [], {}, camera), /unauthorized/);
  assert.throws(() => auditSymbols(" U _AVMediaTypeAudio", mac, [], needs), /unauthorized/);
});

test("an archive may offer statfs, a program that has it must say so itself", () => {
  auditSymbols(" U _statfs\n U _fstatvfs", target, explainedIn("vendor.a", coreReasons));
  assert.throws(() => auditSymbols(" U _statfs", target, explainedIn("Writer", coreReasons)), /DiskSpace/);
  assert.throws(() => auditSymbols(" U _OBJC_CLASS_$_CLLocationManager", target, explainedIn("vendor.a", coreReasons)), /unauthorized/);
});
test("what lies beside a built program leaves the folder of code", () => {
  const dir = mkdtempSync(join(tmpdir(), "sidecars-"));
  try {
    const code = join(dir, "MacOS"), resources = join(dir, "Resources"), symbols = join(dir, "dSYMs"), exe = join(code, "App");
    for (const d of [code, resources, exe + ".dSYM"]) mkdirSync(d);
    writeFileSync(exe, "");
    writeFileSync(exe + ".licenses.txt", "MIT");
    assert.equal(sidecars(exe, resources, symbols), true);
    assert.deepEqual([code, resources, symbols].map(d => readdirSync(d)), [["App"], ["licenses.txt"], ["App.app.dSYM"]]);
    assert.equal(sidecars(exe, resources, symbols), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
