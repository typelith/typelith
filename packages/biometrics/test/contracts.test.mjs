import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertHost, CAP_TARGETS, listResolvedFiles, refusals } from "../../lapis-capability-types/test/support/contracts.mjs";

const entries = {
  biometrics: ["index"],
  notifications: ["index", "alarm", "foreground", "push"],
  camera: ["index", "preview", "scanner"],
  audio: ["index", "record"],
  location: ["index", "background"],
  bluetooth: ["index"],
};

// Hosts that are real implementations (not NOT_IMPLEMENTED stubs) and what their entries do when called without the
// platform service: they are covered end to end by linux.test.mjs of their package (lith build + the real services),
// not here (their @typelith/bindgen-dbus import only exists inside a lith build). `null` = not importable under Node.
const implemented = {
  linux: { "audio/index": null, "biometrics/index": null, "notifications/index": null, "camera/index": null, "bluetooth/index": null, "location/index": null, "location/background": "UNSUPPORTED_OS" },
  // Objective-C bindings, covered on a Mac by packages/lapis-capability-types/test/macos-packages.test.mjs
  macos: { "camera/index": null, "camera/preview": null, "camera/scanner": null, "biometrics/index": null, "notifications/index": null,
    "notifications/alarm": null, "location/index": null, "bluetooth/index": null },
  windows: { "biometrics/index": null, "notifications/index": null },
  android: {
    "biometrics/index": null, "notifications/index": null, "notifications/alarm": null, "notifications/foreground": null,
    "camera/index": null, "camera/preview": null, "camera/scanner": null,
    "audio/index": null, "audio/record": null,
    "location/index": null, "location/background": null, "bluetooth/index": null,
  },
};

const none_ = {
  "biometrics/index": ["web"],
  "location/background": ["web"],
  // exact alarms: a browser has none; a foreground service is an Android notion
  "notifications/alarm": ["web"],
  "notifications/foreground": ["ios", "macos", "darwin", "windows", "linux", "web"],
  "notifications/push": ["linux"],
};
const unwritten_ = {
  "notifications/alarm": ["ios", "darwin", "windows", "linux"],
  "notifications/push": ["ios", "macos", "darwin", "android", "windows"],
};

describe("#host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("the checker resolves every entry for " + target, async () => {
      const files = await listResolvedFiles(import.meta.dirname, target);
      for (const [pkg, names] of Object.entries(entries)) {
        for (const name of names) {
          // Targets that have no such facility (the stub is unsupported.ts) or where it is not written
          const none = none_[pkg + "/" + name]?.includes(target);
          const unwritten = unwritten_[pkg + "/" + name]?.includes(target);
          const os = none ? "unsupported" : target;
          const real = unwritten ? undefined : implemented[os]?.[pkg + "/" + name];
          const shared = unwritten || (real === undefined && os !== "web" && os !== "unsupported");
          const path = assertHost(files, pkg, shared ? "unimplemented" : os, name === "index" ? "" : name);
          if (os !== "web" || shared) {
            if (real === null) {
              // Real Linux hosts go through the generated D-Bus bindings; real Android hosts through JNI (packages/<pkg>/test/android.test.mjs).
              if (os === "linux") {
                assert.ok(files.some(f => f.endsWith("/packages/bindgen-dbus/src/bus.ts")));
                const entry = pkg === "audio" ? "/src/host/mpris.ts" : "/src/gen/linux.gen.ts";
                assert.ok(files.some(f => f.endsWith("/packages/" + pkg + entry)));
              }
              continue;
            }
            const host = await import(new URL("../../" + path, import.meta.url));
            for (const call of Object.values(host).flatMap(refusals)) {
              await assert.rejects(call, { code: real ?? (os === "unsupported" ? "UNSUPPORTED_OS" : "NOT_IMPLEMENTED") });
            }
          }
        }
      }
    });
  }
});

for (const [pkg, names] of Object.entries(entries)) {
  test(pkg + " exposes separate entries and rejects unsupported hosts", async () => {
    const base = new URL("../../" + pkg + "/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("package.json", base)));
    const entries = Object.fromEntries(names.map((name) =>
      [name === "index" ? "." : "./" + name, "./src/" + name + ".ts"]));
    const runtime = pkg === "camera" ? { "./android-frames": { "lith-android": "./src/android-frames.ts" } }
      : pkg === "audio" ? { "./linux-runtime": { "lith-linux": "./src/host/linux.ts", "types": "./src/host/linux.ts" },
        "./android-runtime": { "lith-android": "./src/host/android.ts" } } : {};
    assert.deepEqual(manifest.exports, { ...entries, ...runtime });
    const seen = new Set();
    for (const path of Object.values(entries)) {
      const api = await import(new URL(path, base));
      for (const [name, fn] of Object.entries(api)) {
        if (name === "PlatformError") continue;
        // location and location/background share permission/watch; notifications and notifications/alarm share cancel
        assert.ok(pkg === "location" || pkg === "notifications" || !seen.has(name), name);
        seen.add(name);
        for (const call of refusals(fn)) await assert.rejects(call, (e) => e instanceof api.PlatformError && e.code === "UNSUPPORTED_OS");
      }
    }
  });
}

test("Web biometrics cannot use WebAuthn to assert a local biometric", async () => {
  const web = await import("../src/host/unsupported.ts");
  await assert.rejects(web.status(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(web.authenticate({ reason: "Unlock" }), { code: "UNSUPPORTED_OS" });
});
