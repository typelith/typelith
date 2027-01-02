import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertHost, CAP_TARGETS, listResolvedFiles, refusals } from "../../lapis-capability-types/test/support/contracts.mjs";

const native = ["ios", "macos", "darwin", "android", "windows", "linux"];
// Per target: the file that #host resolves to. "web", "android", "linux" and "macos" are real halves; where a package
// is not named for a target, its build takes unsupported.ts.
const all = (targets, file) => Object.fromEntries(targets.map((t) => [t, file]));
const hosts = {
  nfc: { ios: "unimplemented", android: "android", windows: "unimplemented", linux: "unimplemented", web: "web" },
  sensors: { ...all(["ios", "darwin", "windows"], "unimplemented"), macos: "macos", android: "android", linux: "linux", web: "web" },
  video: { ...all(["ios", "macos", "darwin", "windows"], "unimplemented"), android: "android", linux: "linux", web: "web" },
  webview: { ...all(native, "unimplemented"), web: "web" },
  storekit: { ...all(["ios", "darwin"], "unimplemented"), macos: "macos" },
  "play-billing": { android: "android" },
};

describe("#host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("contracts and private resolution under " + target, async () => {
      const files = await listResolvedFiles(import.meta.dirname, target);
      for (const [pkg, targets] of Object.entries(hosts)) {
        const os = targets[target] ?? "unsupported";
        const linux = os === "linux" && (pkg === "sensors" || pkg === "video");
        const path = assertHost(files, pkg, os);
        const root = new URL("../../" + pkg + "/", import.meta.url);
        const manifest = JSON.parse(readFileSync(new URL("package.json", root)));
        assert.deepEqual(manifest.exports, pkg === "video"
          ? { ".": "./src/index.ts", "./preview": "./src/preview.ts" } : { ".": "./src/index.ts" });
        assert.deepEqual(Object.keys(manifest.imports["#host"]), [...native.map((t) => "lith-" + t), "browser", "default"]);
        if (linux && pkg === "video") {
          assert.ok(files.some(f => f.endsWith("/packages/audio/src/host/linux.ts")));
          assert.ok(files.some(f => f.endsWith("/packages/video/src/host/preview/android.ts")));
        }
        // the Swift binding (test/macos.test.mjs of storekit runs it) and the real halves are not called here
        if (os !== "unimplemented" && os !== "unsupported") continue;
        const api = await import(new URL("src/index.ts", root));
        const host = await import(new URL("../../" + path, import.meta.url));
        assert.deepEqual(Object.keys(host), Object.keys(api).filter((name) => name !== "PlatformError"));
        for (const [name, fn] of Object.entries(host)) {
          const code = os === "unimplemented" ? "NOT_IMPLEMENTED" : "UNSUPPORTED_OS";
          for (const call of refusals(fn)) await assert.rejects(call, (e) => e instanceof api.PlatformError && e.code === code, pkg + "." + name);
          if (target === "unsupported") assert.equal(api[name], fn);
        }
      }
    });
  }
});
