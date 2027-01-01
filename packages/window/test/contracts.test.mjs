import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../../host-node/src/ts-loader.mjs"; // the hosts are imported below, also under a bare `node --test`
import { assertHost, CAP_TARGETS, listResolvedFiles } from "../../lapis-capability-types/test/support/contracts.mjs";

const packages = ["window", "shortcut", "tray"];
// Hosts that are real implementations, not NOT_IMPLEMENTED stubs: type-checked by the checker above
// and covered end to end by each package's test/{linux,macos,android,windows}.test.mjs (lith build + real services), not imported under Node.
// Shortcut's hosts are checked by its own contracts.test.mjs.
const real = { window: ["android", "linux", "macos", "windows"], tray: ["linux", "windows"] };

describe("#host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("contracts and #host resolution for " + target, async () => {
      const files = await listResolvedFiles(import.meta.dirname, target);
      assertHost(files, "window", target === "web" ? "web" : "unsupported", "web");
      const mobile = target === "ios" || target === "android";
      for (const [pkg, hosts] of Object.entries(real)) {
        const host = (mobile || target === "web") && pkg === "tray" ? "unsupported" : target;
        const stub = !hosts.includes(host) && host !== "web" && host !== "unsupported";
        const path = assertHost(files, pkg, stub ? "unimplemented" : host);
        if (!stub) continue;
        const { currentWindow, ...rest } = await import("../../" + path);
        if (pkg === "window") {
          assert.throws(currentWindow, { code: "SYSTEM_POLICY" }, "nothing is rendered");
        }
        for (const fn of Object.values(rest)) await assert.rejects(async () => fn(), { code: "NOT_IMPLEMENTED" });
      }
    });
  }
});

for (const pkg of packages) {
  test(pkg + " exposes its declared entries and rejects unsupported hosts", async () => {
    const dir = new URL("../../" + pkg + "/", import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL("package.json", dir)));
    const entries = { ".": "./src/index.ts" };
    if (pkg === "window") entries["./web"] = "./src/web.ts";
    assert.deepEqual(manifest.exports, entries);
    const { PlatformError, ...api } = await import(new URL("src/index.ts", dir));
    if (pkg === "window") {
      assert.deepEqual(Object.keys(api), ["currentWindow"]);
      const web = await import("@lapisui/window/web");
      assert.deepEqual(Object.keys(web), ["PlatformError", "openWindow"]);
      await assert.rejects(web.openWindow(), e => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
    }
    for (const fn of Object.values(api)) {
      await assert.rejects(async () => fn(), (e) => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
    }
  });
}
