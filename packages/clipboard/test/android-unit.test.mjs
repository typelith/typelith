// @lapisui/clipboard on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("readImagePng closes Java InputStream before releasing JNI handle when readChunk throws", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    export const calls = [];
    const stream = {
      close_() { calls.push("close_"); },
      async close() { calls.push("close"); },
    };
    const uri = { close() {} };
    const cr = { openInputStream: () => stream, close() {} };
    const item = { getUri: () => uri, close() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {} };
    const desc = { hasMimeType: () => true, close() {} };
    const cm = { getPrimaryClipDescription: () => desc, getPrimaryClip: () => clip, close() {} };
    export const applicationContext = () => ({ getSystemService: () => cm, getContentResolver: () => cr });
    export const LapisFileProvider = { readChunk() { throw new Error("io fail"); } };
    export const BitmapFactory = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, ClipData_Item = {}, ClipboardManager = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(host.readImagePng(), /io fail/);
  assert.deepEqual(fixture.calls, ["close_", "close"]);
});

test("readImagePng does not mask read error when close_() throws, but propagates close_() error on normal exit", async () => {
  const { host: h1, fixture: f1 } = await androidHost(new URL("../src/host/android.ts?test=r2-mask", import.meta.url), `
    export const calls = [];
    const stream = {
      close_() { calls.push("close_"); throw new Error("close fail"); },
      async close() { calls.push("close"); },
    };
    const uri = { close() {} };
    const cr = { openInputStream: () => stream, close() {} };
    const item = { getUri: () => uri, close() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {} };
    const desc = { hasMimeType: () => true, close() {} };
    const cm = { getPrimaryClipDescription: () => desc, getPrimaryClip: () => clip, close() {} };
    export const applicationContext = () => ({ getSystemService: () => cm, getContentResolver: () => cr });
    export const LapisFileProvider = { readChunk() { throw new Error("original read fail"); } };
    export const BitmapFactory = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, ClipData_Item = {}, ClipboardManager = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(h1.readImagePng(), /original read fail/);
  assert.deepEqual(f1.calls, ["close_", "close"]);

  const { host: h2, fixture: f2 } = await androidHost(new URL("../src/host/android.ts?test=r2-close-throw", import.meta.url), `
    export const calls = [];
    const stream = {
      close_() { calls.push("close_"); throw new Error("close fail"); },
      async close() { calls.push("close"); },
    };
    const uri = { close() {} };
    const cr = { openInputStream: () => stream, close() {} };
    const item = { getUri: () => uri, close() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {} };
    const desc = { hasMimeType: () => true, close() {} };
    const cm = { getPrimaryClipDescription: () => desc, getPrimaryClip: () => clip, close() {} };
    export const applicationContext = () => ({ getSystemService: () => cm, getContentResolver: () => cr });
    export const LapisFileProvider = { readChunk() { return new Uint8Array(0); } };
    export const BitmapFactory = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, ClipData_Item = {}, ClipboardManager = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(h2.readImagePng(), /close fail/);
  assert.deepEqual(f2.calls, ["close_", "close"]);
});

test("the plain text beside an HTML clip has its lines and characters, and no style or script", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?plain", import.meta.url), `
    export const made = [];
    export const ClipData = { newHtmlText: (label, text) => { made.push(text); return { close() {} }; } };
    const cm = { setPrimaryClip() {}, close() {} };
    export const applicationContext = () => ({ getSystemService: () => cm });
    export const BitmapFactory = {}, Build_VERSION = { SDK_INT: () => 30 }, ByteArrayOutputStream = {}, ClipData_Item = {}, ClipboardManager = {}, LapisFileProvider = {}, PersistableBundle = {}, Uri = {};
  `);
  await host.write({ html: "<style>p { color: red }</style><p>a &amp;lt; b</p><p>c&#10;d&nbsp;&#x263a;<br>e</p><SCRIPT type=x>\nrun()</SCRIPT >" });
  assert.deepEqual(fixture.made, ["a &lt; b\nc\nd\u00a0\u263a\ne"]);
});
