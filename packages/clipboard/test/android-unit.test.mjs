// @lapisui/clipboard on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

const STUB_BASE = `
  const wrapSvc = (svc) => ({ as: () => svc, close() {}, [Symbol.dispose]() {} });
  export class Context {
    constructor(app) { this._app = app; }
    getContentResolver() { return this._app.getContentResolver(); }
    getCacheDir() { return this._app.getCacheDir?.() ?? null; }
    getPackageName() { return this._app.getPackageName?.() ?? null; }
  }
  export class ClipboardManager {
    constructor(svc) { this._svc = svc; }
    getPrimaryClipDescription() { return this._svc.getPrimaryClipDescription(); }
    getPrimaryClip() { return this._svc.getPrimaryClip(); }
    setPrimaryClip(c) { return this._svc.setPrimaryClip(c); }
    clearPrimaryClip() { return this._svc.clearPrimaryClip(); }
    close() { this._svc.close?.(); }
    [Symbol.dispose]() { this.close(); }
  }
`;

test("readImagePng closes Java InputStream before releasing JNI handle when read throws", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    ${STUB_BASE}
    export const calls = [];
    const stream = {
      async read() { throw new Error("io fail"); },
      async close_() { calls.push("close_"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    const uri = { close() {}, [Symbol.dispose]() {} };
    const cr = { async openInputStream() { return stream; }, close() {}, [Symbol.dispose]() {} };
    const item = { getUri: () => uri, close() {}, [Symbol.dispose]() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {}, [Symbol.dispose]() {} };
    const desc = { hasMimeType: () => true, close() {}, [Symbol.dispose]() {} };
    const cm = { async getPrimaryClipDescription() { return desc; }, async getPrimaryClip() { return clip; }, close() {} };
    export const application = () => ({ getContentResolver: () => cr });
    export const systemService = () => wrapSvc(cm);
    export const BitmapFactory = {}, Bitmap_CompressFormat = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(host.readImagePng(), /io fail/);
  assert.deepEqual(fixture.calls, ["close_", "close"]);
});

test("readImagePng does not mask read error when close_() throws, but propagates close_() error on normal exit", async () => {
  const { host: h1, fixture: f1 } = await androidHost(new URL("../src/host/android.ts?test=r2-mask", import.meta.url), `
    ${STUB_BASE}
    export const calls = [];
    const stream = {
      async read() { throw new Error("original read fail"); },
      async close_() { calls.push("close_"); throw new Error("close fail"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    const uri = { close() {}, [Symbol.dispose]() {} };
    const cr = { async openInputStream() { return stream; }, close() {}, [Symbol.dispose]() {} };
    const item = { getUri: () => uri, close() {}, [Symbol.dispose]() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {}, [Symbol.dispose]() {} };
    const desc = { hasMimeType: () => true, close() {}, [Symbol.dispose]() {} };
    const cm = { async getPrimaryClipDescription() { return desc; }, async getPrimaryClip() { return clip; }, close() {} };
    export const application = () => ({ getContentResolver: () => cr });
    export const systemService = () => wrapSvc(cm);
    export const BitmapFactory = {}, Bitmap_CompressFormat = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(h1.readImagePng(), /original read fail/);
  assert.deepEqual(f1.calls, ["close_", "close"]);

  const { host: h2, fixture: f2 } = await androidHost(new URL("../src/host/android.ts?test=r2-close-throw", import.meta.url), `
    ${STUB_BASE}
    export const calls = [];
    const stream = {
      async read() { return -1; },
      async close_() { calls.push("close_"); throw new Error("close fail"); },
      close() { calls.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
    const uri = { close() {}, [Symbol.dispose]() {} };
    const cr = { async openInputStream() { return stream; }, close() {}, [Symbol.dispose]() {} };
    const item = { getUri: () => uri, close() {}, [Symbol.dispose]() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {}, [Symbol.dispose]() {} };
    const desc = { hasMimeType: () => true, close() {}, [Symbol.dispose]() {} };
    const cm = { async getPrimaryClipDescription() { return desc; }, async getPrimaryClip() { return clip; }, close() {} };
    export const application = () => ({ getContentResolver: () => cr });
    export const systemService = () => wrapSvc(cm);
    export const BitmapFactory = {}, Bitmap_CompressFormat = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(h2.readImagePng(), /close fail/);
  assert.deepEqual(f2.calls, ["close_", "close"]);
});

test("readImagePng maps Java SecurityException to PlatformError PERMISSION_DENIED", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?test=sec", import.meta.url), `
    ${STUB_BASE}
    import { jni } from "lith:ffi";
    const uri = { close() {}, [Symbol.dispose]() {} };
    const cr = { async openInputStream() { throw new jni.JavaException("java.lang.SecurityException", "denied"); }, close() {}, [Symbol.dispose]() {} };
    const item = { getUri: () => uri, close() {}, [Symbol.dispose]() {} };
    const clip = { getItemCount: () => 1, getItemAt: () => item, close() {}, [Symbol.dispose]() {} };
    const desc = { hasMimeType: () => true, close() {}, [Symbol.dispose]() {} };
    const cm = { async getPrimaryClipDescription() { return desc; }, async getPrimaryClip() { return clip; }, close() {} };
    export const application = () => ({ getContentResolver: () => cr });
    export const systemService = () => wrapSvc(cm);
    export const BitmapFactory = {}, Bitmap_CompressFormat = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, PersistableBundle = {}, Uri = {};
  `);
  await assert.rejects(host.readImagePng(), { code: "PERMISSION_DENIED" });
});

test("the plain text beside an HTML clip has its lines and characters, and no style or script", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?plain", import.meta.url), `
    ${STUB_BASE}
    export const made = [];
    export const ClipData = { newHtmlText: (label, text) => { made.push(text); return { close() {}, [Symbol.dispose]() {} }; } };
    const cm = { async setPrimaryClip() {}, close() {} };
    export const application = () => ({});
    export const systemService = () => wrapSvc(cm);
    export const BitmapFactory = {}, Bitmap_CompressFormat = {}, Build_VERSION = { SDK_INT: 30 }, ByteArrayOutputStream = {}, PersistableBundle = {}, Uri = {};
  `);
  await host.write({ html: "<style>p { color: red }</style><p>a &amp;lt; b</p><p>c&#10;d&nbsp;&#x263a;<br>e</p><SCRIPT type=x>\nrun()</SCRIPT >" });
  assert.deepEqual(fixture.made, ["a &lt; b\nc\nd\u00a0\u263a\ne"]);
});
