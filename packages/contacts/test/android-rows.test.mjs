// updateContact on Android changes the rows that were edited and no others: the plan, the batch against a provider that fails, and
// a contact of two raw contacts in the real ContactsProvider of an emulator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import { MIME_EMAIL, MIME_NAME, MIME_PHONE, editsOf } from "../src/host/full/android-rows.ts";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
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
  const close = async () => {};
  const answers = ${JSON.stringify(answers)};
  const cursor = rows => { let i = 0; return { moveToFirst: () => rows.length > 0, moveToNext: () => ++i < rows.length, getColumnIndex: c => 0,
    isNull: c => rows[i][c] === null, getLong: c => BigInt(rows[i][c]), getString: c => rows[i][c], close_() {}, close }; };
  const resolver = { close, query: () => { const rows = answers.shift(); return rows === null ? undefined : cursor(rows); },
    insert() { calls.push("insert"); return { close }; }, delete_(uri, where, args) { calls.push(["delete", ...args]); return 1; },
    applyBatch(authority, operations) { calls.push("batch of " + operations.length); ${batch} } };
  export const fullApplicationContext = () => ({ checkSelfPermission: () => 0, getContentResolver: () => resolver });
  export const Uri = { parse: () => ({ close }) }, ContentUris = { parseId: () => 7n }, LapisHost = {};
  export const ContentValues = { init: () => ({ close, size: () => 1, putNull() {}, putStringLong() {}, putStringString() {}, putStringInteger() {} }) };
  const builder = () => ({ close, withValues() {}, withValueBackReference() {}, withSelection() {}, withExpectedCount() {}, build: () => ({ close }) });
  export const ContentProviderOperation = { newInsert: builder, newUpdate: builder, newDelete: builder };
`);
const data = { displayName: "Eva", phones: ["1"], emails: [] };

test("a provider that fails is heard of, and nothing is written outside the batch", async () => {
  const { host, fixture } = await provider("update", `throw new Error("disk full");`, [[["Ada", 10]], [[1, 10, MIME_NAME, "Ada"]]]);
  await assert.rejects(host.updateContact("5", data), /disk full/);
  assert.deepEqual(fixture.calls, ["batch of 2"]);

  // Null name_raw_contact_id falls back to the existing MIME_NAME row's rawId instead of raw_contact_id = 0.
  const { host: nullRawHost, fixture: nullRawFix } = await provider("null-raw", `return [];`, [[["Ada", null]], [[1, 10, MIME_NAME, "Ada"]]]);
  await nullRawHost.updateContact("5", data);
  assert.deepEqual(nullRawFix.calls, ["batch of 2"]);
});

test("a new contact whose id cannot be found is taken back", async () => {
  for (const [tag, answer] of [["none", []], ["silent", null]]) {
    const { host, fixture } = await provider(tag, `return [{ uri: () => ({ close }), close }];`, [answer]);
    await assert.rejects(host.createContact(data), { code: "INTERNAL" });
    assert.deepEqual(fixture.calls, ["batch of 3", ["delete", "7"]]);
  }
  const { host } = await provider("found", `return [{ uri: () => ({ close }), close }];`, [[[42]]]);
  assert.equal((await host.createContact(data)).id, "42", "the contact's id, not the raw contact's 7");
});

test("a query the provider does not answer is not an empty address book", async () => {
  for (const [tag, answers] of [["names", [null]], ["phones", [[], null]], ["mail", [[], [], null]]]) {
    const { host } = await provider(`list-${tag}`, "", answers);
    await assert.rejects(host.listContacts(), { code: "INTERNAL" });
  }
});

const URI = "content://com.android.contacts/";
const content = (...args) => shell("content", ...args);
/** Rows of a query, each {column: text}. */
const query = (table, columns, where) => [...content("query", "--uri", URI + table, "--projection", columns.join(":"), "--where", `"${where}"`).matchAll(/^Row: \d+ (.*)$/gm)]
  .map(m => Object.fromEntries(m[1].split(/, (?=\w+=)/).map(pair => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)])));
function rawContact(sourceId) {
  content("insert", "--uri", URI + "raw_contacts", "--bind", "account_type:n:", "--bind", "account_name:n:", "--bind", `sourceid:s:${sourceId}`);
  const [raw] = query("raw_contacts", ["_id"], `sourceid='${sourceId}' AND deleted=0`);
  assert.ok(raw, "the raw contact is there");
  return raw._id;
}
const addRow = (raw, mime, value, type, ...more) => content("insert", "--uri", URI + "data", "--bind", `raw_contact_id:i:${raw}`, "--bind", `mimetype:s:${mime}`,
  "--bind", `data1:s:'${value}'`, ...(type === undefined ? [] : ["--bind", `data2:i:${type}`]), ...more.flatMap(bind => ["--bind", bind]));

test("a rename and a new number leave the labels, the notes and the other account's rows alone", { skip: skipReason() }, async () => {
  const APP = "dev.typelith.e2econtactrows", NOTE = "vnd.android.cursor.item/note", SAID = ["data7:s:gureisu", "data8:s:burusuta", "data9:s:hoppa"];
  const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/rows-main.ts"), appId: APP, name: "E2ERows", mode: "release" });
  const raws = [];
  try {
    raws.push(rawContact("lith-rows-1"), rawContact("lith-rows-2"), rawContact("lith-rows-3"));
    const [first, second, other] = raws;
    // Marked as the name to show: which of two names Android shows by itself is its own affair.
    addRow(first, MIME_NAME, "Dr. Grace Brewster Hopper Jr.", undefined, "is_super_primary:i:1", ...SAID);
    addRow(first, MIME_PHONE, "+15550301", 3); // work
    addRow(first, NOTE, "keep me");
    addRow(second, MIME_NAME, "G. Hopper", undefined, ...SAID);
    addRow(second, MIME_PHONE, "+15550302", 1); // home
    addRow(other, MIME_NAME, "Ada Lovelace", undefined, ...SAID);
    addRow(other, MIME_PHONE, "+15550304", 3);
    content("update", "--uri", URI + "aggregation_exceptions", "--bind", "type:i:1", "--bind", `raw_contact_id1:i:${first}`, "--bind", `raw_contact_id2:i:${second}`);
    assert.equal(new Set([first, second].map(id => query("raw_contacts", ["contact_id"], `_id=${id}`)[0].contact_id)).size, 1, "one contact of both");
    installAndStart(built.apk, APP, { grant: ["android.permission.READ_CONTACTS", "android.permission.WRITE_CONTACTS"] });
    const lines = waitLog(ls => ls.includes("done") ? ls : undefined, "done");
    assert.deepEqual(lines, ["permission granted", `before ["Dr. Grace Brewster Hopper, Jr.",["+15550301","+15550302"]]`, `renamed ["Grace Murray",["+15550301","+15550302"]]`, "done"]);
    const rows = raw => query("data", ["mimetype", "data1", "data2"], `raw_contact_id=${raw}`).map(r => [r.mimetype.split("/")[1], r.data1, r.data2]).sort();
    assert.deepEqual(rows(first), [["email_v2", "grace@lith.dev", "1"], ["name", "Grace Murray", "Grace"], ["note", "keep me", "NULL"], ["phone_v2", "+15550301", "3"]]);
    assert.deepEqual(rows(second), [["name", "G. Hopper", "G"], ["phone_v2", "+15550303", "1"]]);
    const name = (raw, ...columns) => Object.values(query("data", columns, `raw_contact_id=${raw} AND mimetype='${MIME_NAME}'`)[0]);
    assert.deepEqual(name(first, "data3", "data4", "data5", "data6", "data7", "data8", "data9"), ["Murray", "NULL", "NULL", "NULL", "NULL", "NULL", "NULL"], "no part of the old name is left");
    assert.deepEqual(name(second, "data7", "data8", "data9"), ["gureisu", "burusuta", "hoppa"], "the name of the other account keeps how it is pronounced");
    assert.deepEqual(rows(other), [["name", "Ada Lovelace", "Ada"], ["phone_v2", "+15550305", "3"]]);
    assert.deepEqual(name(other, "data7", "data8", "data9"), ["gureisu", "burusuta", "hoppa"], "so does a contact whose number alone was changed");
  } finally {
    stopApp(APP);
    for (const id of raws) content("delete", "--uri", URI + "raw_contacts", "--where", `"_id=${id}"`);
    built.cleanup();
  }
});
