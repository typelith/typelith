import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertHost, CAP_TARGETS, listResolvedFiles } from "./support/contracts.mjs";

const cwd = import.meta.dirname;
const packages = ["app", "browser", "clipboard", "share"];
// Linux / Android / Windows hosts that are real implementations, not NOT_IMPLEMENTED stubs: covered end to end by the
// packages' own linux.test.mjs / android.test.mjs / windows.test.mjs (lith build + real services); their @typelith/bindgen-dbus /
// @typelith/bindgen-android / @typelith/bindgen-windows / lith:* imports exist only inside a lith build, so they are type-checked here and not
// imported under Node.
const realLinux = new Set(["app", "browser", "share", "clipboard"]);
const realAndroid = new Set(["app", "browser", "share", "clipboard"]);
const realWindows = new Set(["app", "browser", "share", "clipboard"]);
// macOS has a half of its own only here (openUrl, the pasteboard); iOS and darwin are stubs.
const realMac = new Set(["app", "clipboard"]);

describe("#host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("the checker checks CAP-1 contracts and resolves #host to " + target, async () => {
      const files = await listResolvedFiles(cwd, target);
      for (const pkg of packages) {
        const shared = ["ios", "macos", "darwin"].includes(target) && !(target === "macos" && realMac.has(pkg));
        const path = assertHost(files, pkg, shared ? "unimplemented" : target);
        if (target === "linux" && pkg === "clipboard") {
          assert.ok(files.some(f => f.endsWith("/lapis/src/clipboard-runtime.ts")));
        }
        const isReal = (target === "linux" && realLinux.has(pkg))
          || (target === "android" && realAndroid.has(pkg))
          || (target === "windows" && realWindows.has(pkg))
          || (target === "macos" && realMac.has(pkg));
        if (target !== "web" && target !== "unsupported" && !isReal) {
          const host = await import(new URL("../../" + path, import.meta.url));
          const { canShare, ...rest } = host;
          if (pkg === "share") assert.equal(canShare(), false);
          for (const fn of Object.values(rest)) await assert.rejects(async () => fn(), { code: "NOT_IMPLEMENTED" });
        }
      }
    });
  }
});

for (const pkg of packages) {
  test(pkg + " exposes only public entries and rejects unsupported hosts", async () => {
    const { PlatformError } = await import(new URL("../../" + pkg + "/src/index.ts", import.meta.url));
    const manifest = JSON.parse(readFileSync(resolve(cwd, "../../", pkg, "package.json")));
    assert.equal(manifest.exports["."], "./src/index.ts");
    assert.deepEqual(Object.keys(manifest.exports), pkg === "app"
      ? [".", "./review", "./licenses", "./locale", "./completion", "./dialog"] : ["."]);
    for (const path of Object.values(manifest.exports)) {
      const api = await import(new URL("../../" + pkg + "/" + path, import.meta.url));
      for (const [name, fn] of Object.entries(api)) {
        if (name === "PlatformError") continue;
        if (name === "autostartStatus" || name === "setAutostart") {
          assert.equal(await fn(), "unsupported");
        } else if (name === "canShare") {
          assert.equal(fn(), false);
        } else {
          await assert.rejects(async () => fn(), (e) => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
        }
      }
    }
  });
}

test("and CAP-1B errors have the same constructor", async () => {
  const { PlatformError } = await import("../src/index.ts");
  for (const pkg of [...packages, "lapis", "picker", "keychain", "device", "passkeys"]) {
    const api = await import(new URL("../../" + pkg + (pkg === "lapis" ? "/dist/index.js" : "/src/index.ts"), import.meta.url));
    assert.equal(api.PlatformError, PlatformError, pkg);
  }
});
