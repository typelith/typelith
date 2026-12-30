import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a write option Linux cannot keep is a rejected promise, not a throw", async () => {
  const { write, writeText } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@lapisui/core/clipboard-runtime": `export const clipboardBackend = () => "x11", clipboardClear = 0, clipboardHas = 0, clipboardRead = 0, clipboardWrite = () => {};
      export const CLIPBOARD_HTML = 1, CLIPBOARD_PNG = 2, CLIPBOARD_TEXT = 3, CLIPBOARD_URL = 4;`,
  }, {});
  const all = [writeText("a", { expiresInMs: 1 }), write({ text: "a" }, { expiresInMs: 1 })];
  for (const promise of all) await assert.rejects(promise, { code: "UNSUPPORTED_OPTION" });
});
