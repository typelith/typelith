// A directory opened under another on Android has a lease of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("a directory is read after the one it was opened under is closed", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?directory", import.meta.url), `
    const disposable = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() { this.close(); } });
    export const tree = { closed: 0, close() { this.closed++; }, [Symbol.dispose]() { this.close(); } };
    const use = uri => { if (uri.closed) throw Error("the native object is closed"); return disposable(); };
    const cursor = disposable({ moveToFirst: () => true, moveToNext: () => false, getColumnIndex: () => 0, isNull: () => false, getString: () => "vnd.android.document/directory", close_() {} });
    const resolver = disposable({ query: () => cursor });
    const intent = disposable({ addFlags: () => disposable(), getData: () => tree });
    export const application = () => ({});
    export class Context { getContentResolver() { return resolver; } }
    export const launchActivityForResult = async () => ({ resultCode: -1, data: intent });
    export const DocumentsContract = { getTreeDocumentId: () => "root", buildChildDocumentsUriUsingTree: use, buildDocumentUriUsingTree: use };
    export const Intent = Object.assign(
      class Intent { constructor(x) { Object.assign(this, x); } static create() { return intent; } },
      { ACTION_OPEN_DOCUMENT_TREE: "TREE", FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2 },
    );
    export const Build_VERSION = {}, LapisDocument = {}, LapisDocument_Callback = {};`);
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
    const disposable = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() { this.close(); } });
    const resolver = disposable({ query: () => null });
    const intent = disposable({ addFlags: () => disposable(), getData: () => disposable() });
    export const application = () => ({});
    export class Context { getContentResolver() { return resolver; } }
    export const launchActivityForResult = async () => ({ resultCode: -1, data: intent });
    export const DocumentsContract = { getTreeDocumentId: () => "root", buildChildDocumentsUriUsingTree: () => disposable() };
    export const Intent = Object.assign(
      class Intent { constructor(x) { Object.assign(this, x); } static create() { return intent; } },
      { ACTION_OPEN_DOCUMENT_TREE: "TREE", FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2 },
    );
    export const Build_VERSION = {}, LapisDocument = {}, LapisDocument_Callback = {};`);
  const root = await host.openDirectory();
  await assert.rejects(Array.fromAsync(root.entries()), { code: "INTERNAL" });
  await root.close();
});
