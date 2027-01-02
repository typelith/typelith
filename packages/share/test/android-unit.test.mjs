// @lapisui/share on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { commonMimeType, sendExtras, shareable } from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("a payload maps onto the SEND extras and commonMimeType covers multiple files", () => {
  assert.deepEqual(sendExtras({ text: "t", url: "https://e.com/x" }), { text: "t\nhttps://e.com/x", title: undefined, fileCount: 0 });
  assert.deepEqual(sendExtras({ title: "T" }), { text: undefined, title: "T", fileCount: 0 });
  assert.deepEqual(sendExtras({ files: [{}] }), { text: undefined, title: undefined, fileCount: 1 });
  assert.throws(() => sendExtras({}), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => sendExtras({ url: "nope" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual([shareable(undefined), shareable({ text: "x" }), shareable({}), shareable({ files: [{}] })], [true, true, false, true]);
  assert.equal(commonMimeType(["image/png", "image/png"]), "image/png");
  assert.equal(commonMimeType(["image/png", "image/jpeg"]), "image/*");
  assert.equal(commonMimeType(["image/png", "text/plain"]), "*/*");
});

const stubContext = `
  export const application = () => ({});
  export class Context { getContentResolver() { return null; } startActivity() {} }
  export const ArrayList = { create: () => ({ add() { return true; }, close() {}, [Symbol.dispose]() {} }) };
`;

test("prepare closes Java FileOutputStream before releasing JNI handle when write throws", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    ${stubContext}
    export const calls = [];
    const out = {
      write() { throw new Error("disk full"); },
      close_() { calls.push("close_"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    export const FileOutputStream = { create: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", close() {}, [Symbol.dispose]() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  const source = {
    name: "a.txt",
    mimeType: "text/plain",
    async openStream() {
      return new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); },
      });
    },
  };
  await assert.rejects(host.prepare({ files: [source] }), /disk full/);
  assert.deepEqual(fixture.calls, ["close_", "close", "revoke"]);

  fixture.calls.length = 0;
  const [branch, sibling] = new ReadableStream({
    start(c) { c.enqueue(new Uint8Array([1])); },
  }).tee();
  try {
    const failed = host.prepare({ files: [{ ...source, openStream: async () => branch }] });
    await assert.rejects(Promise.race([failed, new Promise(resolve => setImmediate(resolve))]), /disk full/);
    assert.deepEqual(fixture.calls, ["close_", "close", "revoke"], "cleanup does not wait for the other tee branch");
    assert.equal(branch.locked, false);
  } finally {
    await sibling.cancel();
  }
});

test("prepare does not mask write error when close_() throws, but propagates close_() error on normal exit", async () => {
  const { host: h1, fixture: f1 } = await androidHost(new URL("../src/host/android.ts?test=r2-mask", import.meta.url), `
    ${stubContext}
    export const calls = [];
    const out = {
      write() { throw new Error("original write fail"); },
      close_() { calls.push("close_"); throw new Error("close fail"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    export const FileOutputStream = { create: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", close() {}, [Symbol.dispose]() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  const source = {
    name: "a.txt",
    mimeType: "text/plain",
    async openStream() {
      return new ReadableStream({
        start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close(); },
      });
    },
  };
  await assert.rejects(h1.prepare({ files: [source] }), /original write fail/);
  assert.deepEqual(f1.calls, ["close_", "close", "revoke"]);

  const { host: h2, fixture: f2 } = await androidHost(new URL("../src/host/android.ts?test=r2-close-throw", import.meta.url), `
    ${stubContext}
    export const calls = [];
    const out = {
      write() {},
      close_() { calls.push("close_"); throw new Error("close fail"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    export const FileOutputStream = { create: () => out };
    export const LapisFileProvider = {
      expireShared() {},
      prepareStage: () => ({ getName: () => "a.txt", close() {}, [Symbol.dispose]() {} }),
      revoke() { calls.push("revoke"); },
    };
    export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
  `);
  await assert.rejects(h2.prepare({ files: [source] }), /close fail/);
  assert.deepEqual(f2.calls, ["close_", "close", "revoke"]);
});

test("files that were not handed over are deleted, and a mail draft does not stand in for them", async () => {
  let cancelled = 0;
  const file = () => ({ name: "a.txt", mimeType: "text/plain", openStream: async () => new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1)); if (globalThis.__lithOnce) c.close(); }, cancel() { cancelled++; } }) });
  const load = (tag, write, start) => androidHost(new URL("../src/host/android.ts?" + tag, import.meta.url), `
    import { jni } from "lith:ffi";
    export const calls = [];
    export const live = new Set(), sweeps = [];
    const handle = () => {
      const h = { close() { live.delete(h); }, [Symbol.dispose]() { this.close(); } };
      live.add(h);
      return h;
    };
    const intent = () => Object.assign(handle(), {
      setType: handle, putExtraStringParcelable: handle, putParcelableArrayListExtra: handle,
      putExtra: handle, addFlags: handle, setData() { calls.push("mail"); return handle(); },
    });
    export const application = () => ({});
    export class Context {
      getContentResolver() { return null; }
      startActivity() { calls.push("start"); ${start} }
    }
    export const ArrayList = { create: () => Object.assign(handle(), { add() { return true; } }) };
    export const FileOutputStream = { create: () => ({ write() { ${write} }, close_() {}, close() {}, [Symbol.dispose]() {} }) };
    export const LapisFileProvider = {
      expireShared() { sweeps.push(calls.length); },
      prepareStage: () => { calls.push("stage"); return { getName: () => "a.txt", close() {}, [Symbol.dispose]() {} }; },
      uriForStage: handle,
      revoke() { calls.push("revoke"); },
    };
    export const ClipData = {}, ClipData_Item = {}, Uri = { parse: handle };
    export const Intent = {
      ACTION_SEND: "SEND", ACTION_SEND_MULTIPLE: "SEND_MULTIPLE", ACTION_SENDTO: "SENDTO",
      EXTRA_TEXT: "TEXT", EXTRA_SUBJECT: "SUBJECT", EXTRA_TITLE: "TITLE", EXTRA_STREAM: "STREAM",
      FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_ACTIVITY_NEW_TASK: 0x10000000,
      create: intent, createChooser: intent,
    };
  `);
  globalThis.__lithOnce = true;
  const none = `throw new jni.JavaException("android.content.ActivityNotFoundException", "No Activity found");`;
  const { host, fixture } = await load("none", "", none);
  await assert.rejects(host.share({ files: [file()], fallback: "email" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.calls.splice(0), ["stage", "start", "revoke"]);
  await assert.rejects(host.share({ files: [file()], url: "no url" }), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(fixture.calls.splice(0), []);
  await assert.rejects(host.share({ text: "x", fallback: "email" }), /ActivityNotFound/);
  assert.deepEqual(fixture.calls.splice(0), ["start", "mail", "start"]);
  assert.equal(fixture.live.size, 0, "no intent handles after failed chooser and mail");

  const works = await load("works", "", "");
  assert.equal((await works.host.share({ files: [file()] })).status, "submitted");
  assert.deepEqual(works.fixture.calls, ["stage", "start"], "the application that got it may still read");
  assert.equal(works.fixture.live.size, 0);
  const batch = { files: [file(), file(), file()], title: "batch", text: "notes" };
  const prepared = await works.host.prepare(batch);
  await works.host.share(prepared);
  assert.equal(works.fixture.live.size, 3, "only the prepared URIs remain");
  await prepared.close();
  await works.host.share(batch);
  assert.deepEqual(works.fixture.sweeps, [0, 2, 6], "one sweep before each payload's first file");
  assert.equal(works.fixture.live.size, 0, "all fluent returns and URIs released");

  globalThis.__lithOnce = false;
  const full = await load("full", `throw new Error("disk full");`, "");
  await assert.rejects(full.host.share({ files: [file()] }), /disk full/);
  assert.deepEqual([full.fixture.calls, cancelled], [["stage", "revoke"], 1]);
});

test("the program and a Worker that share in one millisecond stage their files apart", async t => {
  t.mock.method(Date, "now", () => 1);
  const tokens = [];
  for (const isolate of ["program", "worker"]) {
    const { host, fixture } = await androidHost(new URL("../src/host/android.ts?isolate=" + isolate, import.meta.url), `
      ${stubContext}
      export const tokens = [];
      export const FileOutputStream = { create: () => ({ write() {}, close_() {}, close() {}, [Symbol.dispose]() {} }) };
      export const LapisFileProvider = {
        expireShared() {}, revoke() {}, uriForStage: () => ({ close() {} }),
        prepareStage(_context, token) { tokens.push(token); return { getName: () => "a.txt", close() {}, [Symbol.dispose]() {} }; },
      };
      export const ClipData = {}, ClipData_Item = {}, Intent = {}, Uri = {};
    `);
    await host.prepare({ files: [new File(["x"], "a.txt")] });
    tokens.push(...fixture.tokens);
  }
  assert.equal(new Set(tokens).size, 2, tokens.join(" "));
  for (const token of tokens) assert.match(token, /^s-/, "LapisFileProvider deletes such files after a day");
});
