// @lapisui/picker on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { mediaIntentSpec, mimeTypesOf } from "../src/host/android-map.ts";
import { androidHost, cursorHost } from "../../bindgen-android/test-support/host.mjs";

test("MIME extraction and Photo Picker vs SAF selection", () => {
  assert.deepEqual(mimeTypesOf([{ accept: { "text/plain": [".txt"], "image/png": [".png"] } }]), ["text/plain", "image/png"]);
  assert.deepEqual(mimeTypesOf(undefined), []);
  const pp = mediaIntentSpec({ mediaTypes: ["image"], maxItems: 3 }, 35);
  assert.equal(pp.photoPicker, true);
  assert.equal(pp.action, "android.provider.action.PICK_IMAGES");
  assert.equal(pp.mimeType, "image/*");
  const saf = mediaIntentSpec({ mediaTypes: ["image", "audio"], maxItems: 2 }, 35);
  assert.equal(saf.photoPicker, false);
  assert.equal(saf.action, "android.intent.action.OPEN_DOCUMENT");
  const old = mediaIntentSpec({ mediaTypes: ["image"] }, 29);
  assert.equal(old.photoPicker, false);
  assert.throws(() => mediaIntentSpec({ maxItems: 0 }, 35), { code: "UNSUPPORTED_OPTION" });
});

test("Cursor closes before releasing the JNI handle on read failure", async () => {
  const { host, fixture } = await cursorHost(new URL("../src/host/android.ts", import.meta.url), "read");
  await assert.rejects(host.openFiles(), /read/);
  assert.deepEqual(fixture.calls, ["close", "release"]);
});

// The provider's streams are only reachable through LapisDocument; `opened` counts the ones opened directly, on the UI worker.
let hosts = 0;
const documentHost = () => androidHost(new URL(`../src/host/android.ts?document=${hosts++}`, import.meta.url), `
  export const calls = [], pending = [];
  export let opened = 0, flags = 0;
  export const documentFlags = { value: 7n };
  const noop = { close() {}, [Symbol.dispose]() {} };
  const stream = { write() {}, flush() {}, close_() {}, close() {}, [Symbol.dispose]() {} };
  const cursor = { moveToFirst: () => true, getColumnIndex: () => 0, isNull: () => false, getLong: () => documentFlags.value, getString: () => "old.txt", close_() {}, close() {}, [Symbol.dispose]() {} };
  const uri = { close() {}, [Symbol.dispose]() {}, getLastPathSegment: () => "old.txt", toString: () => "content://old" };
  const resolver = { close() {}, [Symbol.dispose]() {}, getType: () => "text/plain", query: () => cursor,
    openInputStream() { opened++; return stream; }, openOutputStream() { opened++; return stream; } };
  const intent = {
    close() {}, [Symbol.dispose]() {}, getData: () => uri, getClipData: () => null,
    addCategory: () => noop, setType: () => noop, addFlags(f) { flags = f; return noop; },
    putExtra: () => noop, putExtraStringBoolean: () => noop, putExtraStringInt: () => noop, putExtraStringStringArray: () => noop,
  };
  export const application = () => ({});
  export class Context { getContentResolver() { return resolver; } }
  export const launchActivityForResult = async () => ({ resultCode: -1, data: intent });
  export const Intent = Object.assign(
    class Intent { constructor(x) { Object.assign(this, x); } static create() { return intent; } },
    { ACTION_OPEN_DOCUMENT: "OPEN", ACTION_OPEN_DOCUMENT_TREE: "TREE", ACTION_CREATE_DOCUMENT: "CREATE",
      CATEGORY_OPENABLE: "OPENABLE", EXTRA_ALLOW_MULTIPLE: "MULT", EXTRA_MIME_TYPES: "MIME", EXTRA_TITLE: "TITLE",
      FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2 },
  );
  export const Build_VERSION = { SDK_INT: 35 }, DocumentsContract = {};
  export const LapisDocument_Callback = {
    implement(methods) {
      return { onResult: methods.onResult, ref() { return this; }, close() {} };
    },
  };
  export const LapisDocument = { at: () => ({
    open(done) { calls.push("open"); pending.push((b, c, m) => done.onResult(b ?? null, c ?? null, m ?? null)); },
    read(n, done) { calls.push("read"); pending.push((b, c, m) => done.onResult(b ?? null, c ?? null, m ?? null)); },
    release() { calls.push("release"); },
    write(b) { calls.push("write " + b.length); if (b.length === 13) throw new Error("disk full"); },
    commit(done) { calls.push("commit"); pending.push((b, c, m) => done.onResult(b ?? null, c ?? null, m ?? null)); },
    discard() { calls.push("discard"); },
    close() { calls.push("close"); },
  }) };
`);

test("a save that is abandoned or fails half-way never touches the document", async () => {
  const { host, fixture } = await documentHost();
  for (const abandon of [f => f.writable.abort(), f => f.close(), f => f.writable.getWriter().abort(new Error("full"))]) {
    const saved = await host.saveFile();
    await abandon(saved);
  }
  assert.equal(fixture.opened, 0, "the document was opened for writing before the save was complete");
  assert.deepEqual(fixture.calls, ["discard", "close", "discard", "close", "discard", "close"]);
  fixture.calls.length = 0;
  const saved = await host.saveFile(), writer = saved.writable.getWriter();
  await writer.write(new Uint8Array(3));
  const closing = writer.close();
  await new Promise(r => setImmediate(r));
  fixture.pending.shift()(undefined, "PERMISSION_DENIED", "read only");
  await assert.rejects(closing, { code: "PERMISSION_DENIED" });
  assert.deepEqual(fixture.calls, ["write 3", "commit", "close"]);
  fixture.calls.length = 0;
  const failing = (await host.saveFile()).writable.getWriter();
  await assert.rejects(failing.write(new Uint8Array(13)), /disk full/);
  assert.deepEqual(fixture.calls, ["write 13", "discard", "close"]);
});

test("a picked file is opened and read off the UI worker", async () => {
  const { host, fixture } = await documentHost();
  const { files: [file] } = await host.openFiles();
  const reading = file.readBytes(16);
  for (const [chunk, code] of [[undefined], [new Uint8Array([1, 2])], [undefined]]) {
    await new Promise(r => setImmediate(r));
    fixture.pending.shift()?.(chunk, code);
  }
  assert.deepEqual([...await reading], [1, 2]);
  assert.equal(fixture.opened, 0, "the provider was called on the UI worker");
  assert.deepEqual(fixture.calls, ["open", "read", "read", "release", "close"]);
});

test("a picked file is saved back through its document, and only where the user allowed writing", async () => {
  const { host, fixture } = await documentHost();
  const { files: [file], close } = await host.openFiles();
  assert.equal(fixture.flags & 2, 2, "the picker is asked for a write grant");
  const writer = (await file.createWritable()).getWriter();
  await writer.write(new Uint8Array(3));
  await writer.write(new Uint8Array(2));
  const saving = writer.close();
  await new Promise(r => setImmediate(r));
  fixture.pending.shift()();
  await saving;
  assert.equal(file.size, 5);
  assert.deepEqual(fixture.calls, ["write 3", "write 2", "commit", "close"]);
  fixture.calls.length = 0;
  const unfinished = (await file.createWritable()).getWriter();
  await unfinished.write(new Uint8Array(1));
  await close.call({ files: [file] });
  assert.deepEqual(fixture.calls, ["write 1", "discard", "close"], "closing the lease gives the save up");
  await assert.rejects(unfinished.close(), { code: "INTERNAL" });
  await assert.rejects(file.createWritable(), { code: "INTERNAL" });
  const { files: [photo] } = await host.pickMedia({ mediaTypes: ["image"] });
  await assert.rejects(photo.createWritable(), { code: "PERMISSION_DENIED" });
  fixture.documentFlags.value = 1n; // the provider: this one cannot be written
  const { files: [fixed] } = await host.openFiles();
  await assert.rejects(fixed.createWritable(), { code: "PERMISSION_DENIED" });
});

test("every URI of an answer is released once, also those over the limit and those of a choice that fails (IP-09)", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?uris", import.meta.url), `
    export const state = { items: 3, failItem: -1, failMeta: -1, taken: [], released: [] };
    const noop = { close() {}, [Symbol.dispose]() {} };
    const thing = { close() {}, [Symbol.dispose]() {}, addCategory: () => noop, setType: () => noop, addFlags: () => noop, putExtraStringStringArray: () => noop, putExtraStringBoolean: () => noop };
    const uri = i => { state.taken.push(i); return { id: i, getLastPathSegment: () => "f" + i, close() { state.released.push(i); }, [Symbol.dispose]() { this.close(); } }; };
    const clip = { getItemCount: () => state.items, close() {}, [Symbol.dispose]() {}, getItemAt: i => { if (i === state.failItem) throw new Error("item"); return { getUri: () => i === state.textItem ? null : uri(i), close() {}, [Symbol.dispose]() {} }; } };
    const answer = { getClipData: () => clip, getData: () => null, close() {}, [Symbol.dispose]() {} };
    const resolver = { close() {}, [Symbol.dispose]() {}, getType: u => { if (u.id === state.failMeta) throw new Error("meta"); return "image/png"; }, query: () => null };
    export const application = () => ({});
    export class Context { getContentResolver() { return resolver; } }
    export const launchActivityForResult = async () => ({ resultCode: -1, data: answer });
    export const Intent = Object.assign(
      class Intent { constructor(x) { Object.assign(this, x); } static create() { return thing; } },
      { ACTION_OPEN_DOCUMENT: "OPEN", CATEGORY_OPENABLE: "OPENABLE", EXTRA_ALLOW_MULTIPLE: "MULT", EXTRA_MIME_TYPES: "MIME",
        FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2 },
    );
    export const Build_VERSION = { SDK_INT: 31 }, DocumentsContract = {}, LapisDocument = {}, LapisDocument_Callback = {};
  `);
  const { state } = fixture;
  const run = async work => { state.taken = []; state.released = []; await work(); assert.deepEqual(state.released, state.taken); return state.taken.length; };
  assert.equal(await run(() => assert.rejects(host.pickMedia({ maxItems: 2 }), { code: "UNSUPPORTED_OPTION" })), 3, "three chosen, two allowed");
  state.items = 2;
  assert.equal(await run(async () => {
    const chosen = await host.pickMedia({ maxItems: 2 });
    assert.equal(chosen.files.length, 2);
    await chosen.close();
    await chosen.close();
  }), 2, "exactly the limit");
  state.textItem = 0;
  assert.equal(await run(async () => {
    const chosen = await host.pickMedia({ maxItems: 1 });
    assert.deepEqual(chosen.files.map(f => f.name), ["f1"]);
    await chosen.close();
  }), 1, "text does not count toward the URI limit");
  state.items = 3;
  state.failItem = 2;
  assert.equal(await run(() => assert.rejects(host.pickMedia({ maxItems: 1 }), /item/)), 1, "the next item must be checked for overflow");
  state.textItem = -1;
  state.failItem = 1;
  assert.equal(await run(() => assert.rejects(host.openFiles(), /item/)), 1);
  state.failItem = -1;
  state.failMeta = 1;
  assert.equal(await run(() => assert.rejects(host.openFiles(), /meta/)), 3);
  state.failMeta = -1;
  state.items = 1;
  assert.equal(await run(async () => {
    const one = await host.openFile();
    assert.equal(one.name, "f0");
    await one.close();
  }), 1, "openFile opens and releases a single URI");
});

test("cancelling Android picker calls returns null", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?cancel", import.meta.url), `
    const noop = { close() {}, [Symbol.dispose]() {} };
    const thing = { close() {}, [Symbol.dispose]() {}, addCategory: () => noop, setType: () => noop, addFlags: () => noop,
      putExtra: () => noop, putExtraStringBoolean: () => noop, putExtraStringInt: () => noop, putExtraStringStringArray: () => noop };
    export const application = () => ({});
    export class Context { getContentResolver() { return null; } }
    export const launchActivityForResult = async () => ({ resultCode: 0, data: null });
    export const Intent = Object.assign(
      class Intent { constructor(x) { Object.assign(this, x); } static create() { return thing; } },
      { ACTION_OPEN_DOCUMENT: "OPEN", ACTION_OPEN_DOCUMENT_TREE: "TREE", ACTION_CREATE_DOCUMENT: "CREATE",
        CATEGORY_OPENABLE: "OPENABLE", EXTRA_ALLOW_MULTIPLE: "MULT", EXTRA_MIME_TYPES: "MIME", EXTRA_TITLE: "TITLE",
        FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2 },
    );
    export const Build_VERSION = { SDK_INT: 35 }, DocumentsContract = {}, LapisDocument = {}, LapisDocument_Callback = {};
  `);
  assert.equal(await host.openFile(), null);
  assert.equal(await host.openFiles(), null);
  assert.equal(await host.openDirectory(), null);
  assert.equal(await host.saveFile(), null);
  assert.equal(await host.exportFile(new Blob(["x"])), null);
  assert.equal(await host.pickMedia(), null);
});
