import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../../host-node/src/ts-loader.mjs";
import { assertHost, CAP_TARGETS, listResolvedFiles } from "../../lapis-capability-types/test/support/contracts.mjs";

const real = new Set(["linux", "windows"]);

describe("@lapisui/tray #host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("contracts and #host resolution for " + target, async () => {
      const files = await listResolvedFiles(import.meta.dirname, target);
      const mobile = target === "ios" || target === "android";
      const host = mobile || target === "web" ? "unsupported" : target;
      const stub = !real.has(host) && host !== "unsupported";
      const path = assertHost(files, "tray", stub ? "unimplemented" : host);
      if (!stub) return;
      const mod = await import("../../" + path);
      for (const fn of Object.values(mod)) await assert.rejects(async () => fn(), { code: "NOT_IMPLEMENTED" });
    });
  }
});

test("tray exposes its declared entry and rejects unsupported hosts", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.deepEqual(manifest.exports, { ".": "./src/index.ts" });
  const { PlatformError, ...api } = await import("../src/index.ts");
  for (const fn of Object.values(api)) {
    await assert.rejects(async () => fn(), (e) => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
  }
});
