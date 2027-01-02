import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError } from "@lapisui/storekit";
import * as web from "../src/host/unsupported.ts";

test("StoreKit Web has no transaction cursor, checkout, sync or refund fallback", async () => {
  const unsupported = e => e instanceof PlatformError && e.code === "UNSUPPORTED_OS";
  for (const open of [web.updates, web.unfinished]) {
    const feed = open();
    await assert.rejects(feed[Symbol.asyncIterator]().next(), unsupported);
    const aborted = open({ signal: AbortSignal.abort() });
    assert.equal((await aborted[Symbol.asyncIterator]().next()).done, true);
  }
  await assert.rejects(web.products(["sku"]), unsupported);
  await assert.rejects(web.purchase("sku"), unsupported);
  await assert.rejects(web.entitlements(), unsupported);
  await assert.rejects(web.sync(), unsupported);
  await assert.rejects(web.requestRefund(1n), unsupported);
});
