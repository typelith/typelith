// updateContact on Android changes the rows that were edited and no others: the plan, the batch against a provider that fails, and
// a contact of two raw contacts in the real ContactsProvider of an emulator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";
import { MIME_NAME, MIME_PHONE } from "../src/host/full/android-rows.ts";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
