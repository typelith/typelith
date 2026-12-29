import { test } from "node:test";
import assert from "node:assert/strict";
import { createTray } from "../src/host/unsupported.ts";
import { PlatformError } from "../src/index.ts";

test("Web has no system tray and never consumes the icon", async () => {
  const icon = { openStream: () => assert.fail("unexpected icon read") };
  await assert.rejects(createTray({ icon }), e => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
});
