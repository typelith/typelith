import assert from "node:assert/strict";
import test from "node:test";
import * as main from "@lapisui/keychain";
import * as biometric from "@lapisui/keychain/biometric";
import * as web from "../src/host/unsupported.ts";
import * as webBio from "../src/host/biometric/unsupported.ts";

for (const [name, api] of Object.entries({ main, biometric, web, webBio })) {
  test(name + " refuses storage without a native vault", async () => {
    for (const [fn, value] of Object.entries({
      getPassword: undefined, getBytes: undefined, setPassword: "test", setBytes: new Uint8Array([1]), deleteItem: undefined,
    })) {
      await assert.rejects(api[fn]("user", value), e => e instanceof main.PlatformError && e.code === "UNSUPPORTED_OS");
    }
  });
}
