import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import {
  createFrontendSession, InlineSerialWorkerPool, InMemoryFrontendCacheStore,
} from "../../compiler/src/fe/index.ts";
import { makeModuleKey } from "../../compiler/src/hir/ids.ts";
import { LITH_TSCONFIG } from "../../compiler/test/support/front-end.mjs";
import { stdMacroRunner } from "../../compiler/test/support/std-macros.mjs";

import { lithLib } from "./support/libraries.mjs";
import { nativeAppModules } from "./support/native-modules.mjs";

const packages = resolve(import.meta.dirname, "../..");
// the native modules (lith:native:dbus, …) exactly as the driver derives them from the prefix's liblith.a manifest
const appModules = nativeAppModules();
const entries = ["picker", "keychain", "keychain/biometric", "keychain/signing", "device", "device/power", "device/network", "passkeys"];

// One in-memory cache for every session of this file: std is compiled once per target, not once per group.
const cache = new InMemoryFrontendCacheStore();

const laterPackages = [
  "audio", "background", "biometrics", "bluetooth", "calendar", "camera", "contacts", "location", "media-library",
  "nfc", "notifications", "play-billing", "sensors", "shortcut", "speech", "storekit", "tray", "video", "webview", "window",
];

// The Linux, Android and Windows hosts of the packages below are real implementations: they use platform modules (lith:fs, lith:ffi,
// lith:native:dbus / jni / winrt), so those targets compile with lib "lith" (plus "lith.ffi" on Windows) and do not pull in the #native stub.

for (const group of [laterPackages, entries, ["app", "browser", "share", "clipboard"]]) {
test("Lith checks public entry points with the native standard library " + group.join(", "), async t => {
  const dir = mkdtempSync(join(tmpdir(), "cap1b-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tsconfigPath = join(dir, "tsconfig.json");
  const files = group.map(entry => {
    const [pkg, sub = "index"] = entry.split("/");
    return join(packages, pkg, "src", sub + ".ts");
  });
  for (const targetOs of ["ios", "macos", "android", "windows", "linux", undefined]) {
    writeFileSync(tsconfigPath, JSON.stringify({
      extends: LITH_TSCONFIG, files, compilerOptions: { module: "NodeNext", allowImportingTsExtensions: group === entries, noEmit: true, lib: lithLib(targetOs) },
    }));
    const checker = openChecker(dir, { targetOs });
    const session = createFrontendSession(
      { tsconfigPath, stdRoot: join(packages, "std"), appModules },
      { fs: createNodeReadonlyFs(), checker, cache,
        workers: new InlineSerialWorkerPool(), macros: stdMacroRunner },
      // As in a real program: @lapisui/capability-types runs code too, which needs std's @lang items.
      { stdClosure: true },
    );
    try {
      const out = await session.compile();
      assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
      if (group === laterPackages) {
        for (const pkg of group) {
          assert.ok(out.hirModules.has(makeModuleKey("@lapisui/" + pkg, "src/index.ts")), String([...out.hirModules.keys()]));
        }
        continue;
      }
      const hosts = [...out.hirModules.keys()].filter(k => k.includes("src/host/") && /\/(ios|macos|darwin|android|windows|linux|unsupported|unimplemented)\.ts$/.test(k));
      // the device root re-exports the contract only: it has no host module
      const hostEntries = group.filter(entry => entry !== "device");
      if (targetOs === "macos" && group === entries) hostEntries.push("biometrics");
      // the macOS halves of app and clipboard take the rest from another half
      const macHalves = targetOs === "macos" ? { app: ["macos", "unimplemented"], clipboard: ["macos", "linux"], device: ["macos"], keychain: ["macos"], picker: ["macos"], biometrics: ["macos"] } : {};
      let count = 0;
      for (const entry of hostEntries) {
        const [pkg, sub] = entry.split("/");
        const sharedHost = targetOs === "ios" || targetOs === "macos";
        const name = sharedHost ? "unimplemented" : targetOs ?? "unsupported";
        for (const half of macHalves[pkg] ?? [name]) {
          const key = makeModuleKey("@lapisui/" + pkg, "src/host/" + (sub ? sub + "/" : "") + half + ".ts");
          assert.ok(out.hirModules.has(key), key);
          count++;
        }
      }
      assert.equal(hosts.length, count, String([...out.hirModules.keys()]));
    } finally {
      await session.dispose();
    }
  }
});
}
