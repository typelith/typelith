import { test } from "node:test";
import assert from "node:assert/strict";
import * as clipboard from "../src/host/web.ts";

test("has never reads and unsupported guarantees never write", async () => {
  let text = "untouched";
  let reads = 0;
  navigator.clipboard = {
    readText() { reads++; return text; },
    read() { reads++; return []; },
    writeText(value) { text = value; },
  };
  assert.equal(await clipboard.has("text"), null);
  assert.equal(reads, 0);
  for (const opts of [{ sensitive: true }, { localOnly: true }, { expiresInMs: 10 }]) {
    await assert.rejects(clipboard.writeText("secret", opts), { code: "UNSUPPORTED_OPTION" });
    await assert.rejects(clipboard.write({ text: "secret" }, opts), { code: "UNSUPPORTED_OPTION" });
  }
  assert.equal(text, "untouched");
  assert.equal((await clipboard.writeText("ok")).expiresInMs, null);
  assert.equal(await clipboard.readText(), "ok");
  await clipboard.clear();
  assert.equal(text, "");
});

test("rich content preserves HTML and PNG bytes", async () => {
  let items = [];
  navigator.clipboard = { write(value) { items = value; }, read() { return items; } };
  globalThis.ClipboardItem = class {
    constructor(data) { this.data = data; this.types = Object.keys(data); }
    getType(type) { return this.data[type]; }
  };
  assert.equal(await clipboard.readHtml(), null);
  const imagePng = Uint8Array.of(137, 80, 78, 71);
  await clipboard.write({ html: "<b>Hi</b>", imagePng });
  assert.equal(await clipboard.readHtml(), "<b>Hi</b>");
  assert.deepEqual(await clipboard.readImagePng(), imagePng);
});

test("denial and API absence are distinguishable", async () => {
  navigator.clipboard = { readText() { throw new DOMException("", "NotAllowedError"); } };
  await assert.rejects(clipboard.readText(), { code: "PERMISSION_DENIED" });
  navigator.clipboard = {};
  await assert.rejects(clipboard.readText(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(clipboard.writeText("text"), { code: "UNSUPPORTED_OS" });
  delete navigator.clipboard;
  await assert.rejects(clipboard.readText(), { code: "UNSUPPORTED_OS" });
});

test("a url is written as plain text, the one form every browser takes", async () => {
  let types;
  navigator.clipboard = { async write([item]) {
    // the Clipboard API refuses the whole write for any other type
    if (item.types.some(type => !["text/plain", "text/html", "image/png"].includes(type))) throw new DOMException("", "NotAllowedError");
    types = Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type).text()])));
  } };
  await clipboard.write({ url: "https://example.org/" });
  assert.deepEqual(types, { "text/plain": "https://example.org/" });
  // There is one plain text: the url would be lost, so nothing is written.
  types = undefined;
  await assert.rejects(clipboard.write({ url: "https://example.org/", text: "a page" }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(types, undefined);
});
