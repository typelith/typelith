// A directory opened under another on Android has a lease of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("a directory is read after the one it was opened under is closed", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?directory", import.meta.url), `
    export const tree = { closed: 0, async close() { this.closed++; } };
    const use = uri => { if (uri.closed) throw Error("the native object is closed"); return { async close() {} }; };
    const cursor = { moveToFirst: () => true, moveToNext: () => false, getColumnIndex: () => 0, isNull: () => false, getString: () => "vnd.android.document/directory", close_() {}, async close() {} };
    export const applicationContext = () => ({ getContentResolver: () => ({ query: () => cursor, async close() {} }) });
    export const DocumentsContract = { getTreeDocumentId: () => "root", buildChildDocumentsUriUsingTree: use, buildDocumentUriUsingTree: use };
    export const Intent = { initString: () => ({ addFlags() {}, async close() {} }) };
    export const LapisHost = { launchIntentForResult(intent, done) { done(-1, { getData: () => tree, async close() {} }); return true; } };
    export const Build_VERSION = {}, LapisDocument = {}, Uri = {};`);
  const list = async directory => { const rows = []; for await (const row of directory.entries()) rows.push(row); return rows; };
  const root = await host.openDirectory();
  const [{ id }] = await list(root);
  const one = await root.openDirectory(id), two = await root.openDirectory(id);
  await root.close();
  await root.close();
  assert.equal((await list(one)).length, 1);
  await one.close();
  assert.equal((await list(two)).length, 1);
  assert.equal(fixture.tree.closed, 0);
  await two.close();
  assert.equal(fixture.tree.closed, 1);
});

test("a directory the provider does not answer for is not an empty one", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts?silent", import.meta.url), `
    export const applicationContext = () => ({ getContentResolver: () => ({ query: () => undefined, async close() {} }) });
    export const DocumentsContract = { getTreeDocumentId: () => "root", buildChildDocumentsUriUsingTree: () => ({ async close() {} }) };
    export const Intent = { initString: () => ({ addFlags() {}, async close() {} }) };
    export const LapisHost = { launchIntentForResult(intent, done) { done(-1, { getData: () => ({ async close() {} }), async close() {} }); return true; } };
    export const Build_VERSION = {}, LapisDocument = {}, Uri = {};`);
  const root = await host.openDirectory();
  await assert.rejects(Array.fromAsync(root.entries()), { code: "INTERNAL" });
  await root.close();
});
