import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError } from "@lapisui/play-billing";
import { open } from "../src/host/unsupported.ts";

test("Web cannot start an Android billing connection", async () => {
  await assert.rejects(open(), e => e instanceof PlatformError && e.code === "UNSUPPORTED_OS");
});
