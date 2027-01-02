// @lapisui/contacts on Android, what needs no device: see android-rows.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { MIME_EMAIL, MIME_NAME, MIME_PHONE, editsOf } from "../src/host/full/android-rows.ts";
const row = (id, rawId, mime, value) => ({ id: BigInt(id), rawId: BigInt(rawId), mime, value });

test("the plan touches only rows whose value changed", () => {
  const rows = [row(1, 10, MIME_NAME, "Ada"), row(2, 10, MIME_PHONE, "1"), row(3, 11, MIME_PHONE, "2"), row(4, 11, MIME_NAME, "Ada L."), row(5, 11, MIME_EMAIL, "a@b")];
  const plan = (data, now = {}) => editsOf({ displayName: "Ada", nameRawId: 10n, rows, ...now }, { displayName: "Ada", phones: ["1", "2"], emails: ["a@b"], ...data })
    .map(e => [e.kind, e.row === undefined ? e.mime : Number(e.row.id), e.value].filter(x => x !== undefined));
  assert.deepEqual(plan({}), []);
  assert.deepEqual(plan({ phones: ["2", "1"] }), [], "the order has no place to go");
  assert.deepEqual(plan({ displayName: "Eva" }), [["update", 1, "Eva"]]);
  assert.deepEqual(plan({ displayName: "Eva" }, { nameRawId: 11n }), [["update", 4, "Eva"]], "the raw contact that names the contact");
  assert.deepEqual(plan({ displayName: "Eva" }, { nameRawId: 12n }), [["insert", MIME_NAME, "Eva"]]);
  assert.deepEqual(plan({ displayName: "" }), [["delete", 1]]);
  assert.deepEqual(plan({ phones: ["1", "3"] }), [["update", 3, "3"]]);
  assert.deepEqual(plan({ phones: ["3"] }), [["delete", 2], ["delete", 3], ["insert", MIME_PHONE, "3"]]);
  assert.deepEqual(plan({ phones: ["1", "2", "2"], emails: [] }), [["insert", MIME_PHONE, "2"], ["delete", 5]]);
});

/** The host over a provider whose batch and queries are given; `calls` has what it was asked to change. */
const provider = (tag, batch, answers) => androidHost(new URL(`../src/host/full/android.ts?${tag}`, import.meta.url), `
  export const calls = [];
  const dispose = { close() {}, [Symbol.dispose]() {} };
  const answers = ${JSON.stringify(answers)};
  const cursor = rows => { let i = 0; return { ...dispose, moveToFirst: () => rows.length > 0, moveToNext: () => ++i < rows.length, getColumnIndex: () => 0,
    isNull: c => rows[i][c] === null, getLong: c => BigInt(rows[i][c]), getString: c => rows[i][c], close_() {} }; };
  const resolver = {
    ...dispose,
    query: () => { const rows = answers.shift(); return rows === null ? null : cursor(rows); },
    insert() { calls.push("insert"); return { ...dispose }; },
    delete_(uri, where, args) { calls.push(["delete", ...args]); return 1; },
    applyBatch(authority, operations) { calls.push("batch of " + operations.items.length); ${batch} },
  };
  export const application = () => ({}), hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
  export class Context { getContentResolver() { return resolver; } }
  export const ArrayList = { create: () => { const items = []; return { ...dispose, items, add(x) { items.push(x); return true; } }; } };
  export const Uri = { parse: () => ({ ...dispose }) }, ContentUris = { parseId: () => 7n };
  export const ContentValues = { create: () => ({ ...dispose, size: () => 1, putNull() {}, putStringLong() {}, put() {}, putStringInteger() {} }) };
  const builder = () => ({ ...dispose, withValues: () => ({ ...dispose }), withValueBackReference: () => ({ ...dispose }), withSelection: () => ({ ...dispose }), withExpectedCount: () => ({ ...dispose }), build: () => ({ ...dispose }) });
  export const ContentProviderOperation = { newInsert: builder, newUpdate: builder, newDelete: builder };
`);
const data = { displayName: "Eva", phones: ["1"], emails: [] };

test("a provider that fails is heard of, and nothing is written outside the batch", async () => {
  const { host, fixture } = await provider("update", `throw new Error("disk full");`, [[["Ada", 10]], [[1, 10, MIME_NAME, "Ada"]]]);
  await assert.rejects(host.update("5", data), /disk full/);
  assert.deepEqual(fixture.calls, ["batch of 2"]);

  // Null name_raw_contact_id falls back to the existing MIME_NAME row's rawId instead of raw_contact_id = 0.
  const { host: nullRawHost, fixture: nullRawFix } = await provider("null-raw", `return [];`, [[["Ada", null]], [[1, 10, MIME_NAME, "Ada"]]]);
  await nullRawHost.update("5", data);
  assert.deepEqual(nullRawFix.calls, ["batch of 2"]);
});

test("a new contact whose id cannot be found is taken back", async () => {
  for (const [tag, answer] of [["none", []], ["silent", null]]) {
    const { host, fixture } = await provider(tag, `return [{ uri: { ...dispose }, ...dispose }];`, [answer]);
    await assert.rejects(host.create(data), { code: "INTERNAL" });
    assert.deepEqual(fixture.calls, ["batch of 3", ["delete", "7"]]);
  }
  const { host } = await provider("found", `return [{ uri: { ...dispose }, ...dispose }];`, [[[42]]]);
  assert.equal((await host.create(data)).id, "42", "the contact's id, not the raw contact's 7");
});

test("a query the provider does not answer is not an empty address book", async () => {
  for (const [tag, answers] of [["names", [null]], ["phones", [[], null]], ["mail", [[], [], null]]]) {
    const { host } = await provider(`list-${tag}`, "", answers);
    await assert.rejects(host.list(), { code: "INTERNAL" });
  }
});
