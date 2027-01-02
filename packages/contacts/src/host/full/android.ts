// Android @lapisui/contacts/full over `jni` of `lith:ffi`:
// READ_CONTACTS / WRITE_CONTACTS + ContactsContract full CRUD (RawContacts + Data rows). A create or an update is one batch, which the
// provider applies whole or not at all.
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application, hasPermission, permissionAsked, requestPermissions } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  ArrayList,
  ContentProviderOperation,
  ContentUris,
  ContentValues,
  Context,
  Uri,
  type ContentProviderOperation_Builder,
  type ContentResolver,
  type Cursor,
} from "../../gen/android-full.gen.js";
import { MIME_EMAIL, MIME_NAME, MIME_PHONE, editsOf, type Row } from "./android-rows.js";

const READ_CONTACTS = "android.permission.READ_CONTACTS";
const WRITE_CONTACTS = "android.permission.WRITE_CONTACTS";

const AUTHORITY = "com.android.contacts";
const CONTACTS_URI = "content://com.android.contacts/contacts";
const RAW_CONTACTS_URI = "content://com.android.contacts/raw_contacts";
const DATA_URI = "content://com.android.contacts/data";
const PHONE_URI = "content://com.android.contacts/data/phones";
const EMAIL_URI = "content://com.android.contacts/data/emails";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

function checkPerm(): Contract.ContactsPermission {
  const read = hasPermission(READ_CONTACTS);
  const write = hasPermission(WRITE_CONTACTS);
  if (read && write) return "granted";
  const asked = permissionAsked(READ_CONTACTS) || permissionAsked(WRITE_CONTACTS);
  return asked ? "denied" : "prompt";
}

function requireGrant(): void {
  if (checkPerm() !== "granted") throw new PlatformError("PERMISSION_DENIED");
}

/** Given, family name, prefix, middle name, suffix; how the given, the middle and the family name are pronounced. */
const NAME_PARTS = ["data2", "data3", "data4", "data5", "data6", "data7", "data8", "data9"];

/** The label of a new row; the API has none to ask for. */
const TYPE: Readonly<Record<string, number | undefined>> = { [MIME_PHONE]: 2 /* TYPE_MOBILE */, [MIME_EMAIL]: 1 /* TYPE_HOME */ };

/** Operations of one batch, each on `uri` with `fill` adding to it. */
class Batch {
  readonly #operations: ContentProviderOperation[] = [];

  add(builder: ContentProviderOperation_Builder | null, values: (v: ContentValues) => void, fill: (b: ContentProviderOperation_Builder) => void = () => {}): void {
    if (builder === null) throw new PlatformError("INTERNAL");
    using _b = builder;
    using v = ContentValues.create();
    values(v);
    if (v.size() > 0) { using _w = builder.withValues(v); }
    fill(builder);
    const operation = builder.build();
    if (operation === null) throw new PlatformError("INTERNAL");
    this.#operations.push(operation);
  }

  /** Throws when one of them fails, and then none has happened. The id of the row that the first one inserted. */
  async apply(cr: ContentResolver): Promise<bigint | undefined> {
    using list = ArrayList.create();
    for (const op of this.#operations) list.add(op);
    const results = await cr.applyBatch(AUTHORITY, list) ?? [];
    try {
      using uri = results[0]?.uri ?? null;
      return uri === null ? undefined : ContentUris.parseId(uri);
    } finally {
      for (const result of results) result?.close();
    }
  }

  close(): void {
    for (const operation of this.#operations) operation.close();
  }
  [Symbol.dispose](): void { this.close(); }
}

function dataValues(v: ContentValues, mime: string, value: string): void {
  v.put("mimetype", mime);
  v.put("data1", value);
  if (mime === MIME_NAME) v.putStringInteger("is_super_primary", 1); // see update
  const type = TYPE[mime];
  if (type !== undefined) v.putStringInteger("data2", type);
}

/** Every row of a query that must be answered. */
function rowsOf<T>(cursor: Cursor | null, read: (c: Cursor) => T): T[] {
  if (cursor === null) throw new PlatformError("INTERNAL", "the contacts provider did not answer");
  using _c = cursor;
  try {
    const out: T[] = [];
    for (let more = cursor.moveToFirst(); more; more = cursor.moveToNext()) out.push(read(cursor));
    return out;
  } finally {
    cursor.close_();
  }
}

export const permission: typeof Contract.permission = {
  get: async () => checkPerm(),
  request: async () => {
    if (checkPerm() === "granted") return "granted";
    await requestPermissions([READ_CONTACTS, WRITE_CONTACTS], "request contacts permission");
    return checkPerm();
  },
};

export const list: typeof Contract.list = async () => {
  if (!hasPermission(READ_CONTACTS)) throw new PlatformError("PERMISSION_DENIED");
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const byId = new Map<string, { displayName: string; phones: string[]; emails: string[] }>();
    using cUri = Uri.parse(CONTACTS_URI);
    using pUri = Uri.parse(PHONE_URI);
    using eUri = Uri.parse(EMAIL_URI);
    if (cUri === null || pUri === null || eUri === null) throw new PlatformError("INTERNAL");
    rowsOf(await cr.query(cUri, ["_id", "display_name"], null, null, "_id ASC"), c => {
      const idIdx = c.getColumnIndex("_id");
      const nameIdx = c.getColumnIndex("display_name");
      if (idIdx < 0 || c.isNull(idIdx)) return;
      const displayName = nameIdx >= 0 && !c.isNull(nameIdx) ? c.getString(nameIdx) ?? "" : "";
      byId.set(String(c.getLong(idIdx)), { displayName, phones: [], emails: [] });
    });
    for (const [uri, field] of [[pUri, "phones"], [eUri, "emails"]] as const) {
      rowsOf(await cr.query(uri, ["contact_id", "data1"], null, null, null), c => {
        const cidIdx = c.getColumnIndex("contact_id");
        const valIdx = c.getColumnIndex("data1");
        if (cidIdx < 0 || valIdx < 0 || c.isNull(cidIdx) || c.isNull(valIdx)) return;
        const entry = byId.get(String(c.getLong(cidIdx)));
        const val = c.getString(valIdx);
        if (entry && val !== null) entry[field].push(val);
      });
    }
    const out: Contract.Contact[] = [];
    for (const [id, entry] of byId) {
      out.push({ id, displayName: entry.displayName, phones: entry.phones, emails: entry.emails });
    }
    return out;
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const create: typeof Contract.create = async data => {
  requireGrant();
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using rawUri = Uri.parse(RAW_CONTACTS_URI);
    using dataUri = Uri.parse(DATA_URI);
    if (rawUri === null || dataUri === null) throw new PlatformError("INTERNAL");
    let rawId: bigint | undefined;
    {
      using batch = new Batch();
      batch.add(ContentProviderOperation.newInsert(rawUri), v => { v.putNull("account_name"); v.putNull("account_type"); });
      const insert = (mime: string, value: string): void => {
        batch.add(ContentProviderOperation.newInsert(dataUri), v => { dataValues(v, mime, value); }, b => { using _r = b.withValueBackReference("raw_contact_id", 0); });
      };
      insert(MIME_NAME, data.displayName);
      for (const phone of data.phones) insert(MIME_PHONE, phone);
      for (const email of data.emails) insert(MIME_EMAIL, email);
      rawId = await batch.apply(cr);
    }
    if (rawId === undefined) throw new PlatformError("INTERNAL", "the contacts provider did not name the new contact");

    // The contact that the provider made of this raw contact, or joined it to: the id that all the other calls take. Without it the
    // caller could not name what was created, so nothing is.
    let contactId: string;
    try {
      const [id] = rowsOf(await cr.query(rawUri, ["contact_id"], "_id = ? AND contact_id IS NOT NULL", [String(rawId)], null), c => String(c.getLong(0)));
      if (id === undefined) throw new PlatformError("INTERNAL", "the new contact has no id");
      contactId = id;
    } catch (e) {
      await cr.delete_(rawUri, "_id = ?", [String(rawId)]);
      throw e;
    }
    return { id: contactId, displayName: data.displayName, phones: [...data.phones], emails: [...data.emails] };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const update: typeof Contract.update = async (id, data) => {
  requireGrant();
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using contactsUri = Uri.parse(CONTACTS_URI);
    using dataUri = Uri.parse(DATA_URI);
    if (contactsUri === null || dataUri === null) throw new PlatformError("INTERNAL");
    const [contact] = rowsOf(await cr.query(contactsUri, ["display_name", "name_raw_contact_id"], "_id = ?", [id], null),
      c => ({ displayName: c.isNull(0) ? "" : c.getString(0) ?? "", nameRawId: c.isNull(1) ? null : c.getLong(1) }));
    if (contact === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
    const rows = rowsOf(await cr.query(dataUri, ["_id", "raw_contact_id", "mimetype", "data1"], "contact_id = ? AND mimetype IN (?,?,?)", [id, MIME_NAME, MIME_PHONE, MIME_EMAIL], "_id ASC"),
      (c): Row => ({ id: c.getLong(0), rawId: c.getLong(1), mime: c.getString(2) ?? "", value: c.getString(3) ?? "" }));
    let nameRawId = contact.nameRawId ?? rows.find(r => r.mime === MIME_NAME)?.rawId ?? rows[0]?.rawId;
    if (nameRawId === undefined) {
      using rawUri = Uri.parse(RAW_CONTACTS_URI);
      if (rawUri === null) throw new PlatformError("INTERNAL");
      [nameRawId] = rowsOf(await cr.query(rawUri, ["_id"], "contact_id = ? AND deleted = 0", [id], "_id ASC"), c => c.getLong(0));
      if (nameRawId === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
    }
    const edits = editsOf({ displayName: contact.displayName, nameRawId, rows }, data);
    if (edits.length === 0) return;
    using batch = new Batch();
    for (const edit of edits) {
      if (edit.kind === "insert") {
        batch.add(ContentProviderOperation.newInsert(dataUri), v => { v.putStringLong("raw_contact_id", nameRawId); dataValues(v, edit.mime, edit.value); });
        continue;
      }
      // Exactly the row that was read, or the batch fails: another application may have changed the contact since.
      const only = (b: ContentProviderOperation_Builder): void => {
        using _s = b.withSelection("_id = ? AND raw_contact_id = ? AND ifnull(data1, '') = ?", [String(edit.row.id), String(edit.row.rawId), edit.row.value]);
        using _e = b.withExpectedCount(1);
      };
      if (edit.kind === "delete") batch.add(ContentProviderOperation.newDelete(dataUri), () => {}, only);
      else batch.add(ContentProviderOperation.newUpdate(dataUri), v => {
        v.put("data1", edit.value);
        if (edit.row.mime !== MIME_NAME) return;
        // Of the names of several raw contacts the system shows the one marked so.
        v.putStringInteger("is_super_primary", 1);
        // The provider splits the name into the first five. What it is not told of keeps the old name's, which the contact shows or is sorted by.
        for (const part of NAME_PARTS) v.putNull(part);
      }, only);
    }
    await batch.apply(cr);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const remove: typeof Contract.remove = async id => {
  requireGrant();
  try {
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using rawUri = Uri.parse(RAW_CONTACTS_URI);
    if (rawUri === null) throw new PlatformError("INTERNAL");
    const count = await cr.delete_(rawUri, "contact_id = ?", [id]);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};
