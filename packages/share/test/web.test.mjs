import { test } from "node:test";
import assert from "node:assert/strict";
import "../../host-node/src/ts-loader.mjs"; // web.ts names its neighbour linux-map.js, as a browser project needs

const { canShare, prepare, share } = await import("../src/host/web.ts");

test("dispatch occurs before yielding and cancellation is distinct from denial", async () => {
  assert.equal(canShare(), false);
  let sent;
  navigator.share = data => { sent = data; };
  navigator.canShare = data => !!data.text;
  assert.equal(canShare({ text: "hi" }), true);
  const pending = share({ text: "hi" });
  assert.deepEqual(sent, { text: "hi" });
  assert.deepEqual(await pending, { status: "submitted", channel: "web", target: null });
  navigator.share = () => { throw new DOMException("", "AbortError"); };
  assert.equal((await share({ text: "hi" })).status, "cancelled");
  navigator.share = () => { throw new DOMException("", "NotAllowedError"); };
  await assert.rejects(share({ text: "hi" }), { code: "PERMISSION_DENIED" });
});

test("prepare stages one-shot files before activation and releases once", async () => {
  let opened = 0, removed = 0, sent;
  const chunks = [];
  const handle = {
    createWritable: () => new WritableStream({ write(chunk) { chunks.push(chunk); } }),
    getFile: () => new File(chunks, "tmp"),
  };
  navigator.storage = { getDirectory: () => ({
    getDirectoryHandle: () => ({ getFileHandle: () => handle }),
    removeEntry() { removed++; },
  }) };
  navigator.share = data => { sent = data; };
  const source = {
    name: "a.txt", mimeType: "text/plain", size: null, replay: "once",
    openStream() { opened++; return new Blob(["hello"]).stream(); },
  };
  const payload = { files: [source] };
  assert.equal(canShare(payload), false);
  await assert.rejects(share(payload), { code: "UNSUPPORTED_OPTION" });
  assert.equal(opened, 0);
  const prepared = await prepare(payload);
  assert.equal(opened, 1);
  const pending = share(prepared);
  assert.equal(sent.files[0].name, "a.txt");
  assert.equal(await sent.files[0].text(), "hello");
  await pending;
  await prepared.close();
  await prepared[Symbol.asyncDispose]();
  assert.equal(removed, 1);
  await assert.rejects(share(prepared), { code: "UNSUPPORTED_OPTION" });
  source.openStream = () => { throw new Error("stream failed"); };
  await assert.rejects(prepare(payload), { code: "INTERNAL" });
  assert.equal(removed, 2);
});

for (const [host, code] of [["unimplemented", "NOT_IMPLEMENTED"], ["unsupported", "UNSUPPORTED_OS"]]) {
  test(`where nothing can be shared (${host}) canShare says so instead of throwing`, async () => {
    const { canShare, share } = await import(`../src/host/${host}.ts`);
    assert.equal(canShare({ text: "hi" }), false);
    await assert.rejects(share({ text: "hi" }), { code });
  });
}

test("without a share sheet, a payload that asks for mail opens a draft", async () => {
  delete navigator.share;
  let opened;
  globalThis.location = { assign(url) { opened = url; } };
  const payload = { title: "A & B", text: "look", url: "https://example.org/?q=1", fallback: "email" };
  assert.equal(canShare(payload), true);
  for (const other of [undefined, { text: "look" }, { ...payload, files: [new File(["x"], "x")] }, { fallback: "email" }]) assert.equal(canShare(other), false);
  for (const input of [payload, await prepare(payload)]) {
    opened = undefined;
    assert.deepEqual(await share(input), { status: "indeterminate", channel: "email", target: null });
    assert.equal(opened, "mailto:?subject=A%20%26%20B&body=look%0A%0Ahttps%3A%2F%2Fexample.org%2F%3Fq%3D1");
  }
  delete globalThis.location;
});
