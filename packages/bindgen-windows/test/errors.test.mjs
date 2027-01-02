// What a package says of a call that Windows refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { PlatformError } from "../../bindgen-runtime/src/transport.ts";

class WinrtError extends Error { constructor(hresult) { super("refused"); this.hresult = hresult; } }

test("the results of Windows with a meaning of their own have a code of their own", async () => {
  const { windowsError } = await importWithStubs(new URL("../src/errors.ts", import.meta.url), { "lith:ffi": "export const winrt = { WinrtError: state };" }, WinrtError);
  for (const [hresult, code] of [[0x80070005, "PERMISSION_DENIED"], [0x80040154, "UNSUPPORTED_OS"], [0x800704c7, "USER_CANCELLED"], [0x80004005, "INTERNAL"]]) {
    const cause = new WinrtError(hresult), error = windowsError(cause);
    assert.ok(error instanceof PlatformError);
    assert.equal(error.code, code);
    assert.equal(error.cause, cause);
  }
  const own = new PlatformError("LOCKED");
  assert.equal(windowsError(own), own);
  assert.equal(windowsError(new TypeError("x")).code, "INTERNAL");
});
