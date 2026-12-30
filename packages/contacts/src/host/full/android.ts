// Android @lapisui/contacts/full (isolated module contacts_full_android):
// READ_CONTACTS / WRITE_CONTACTS + ContactsContract full CRUD (RawContacts + Data rows). A create or an update is one batch, which the
// provider applies whole or not at all.
import type * as Contract from "../../contract.d.ts";
import { closeOwned, PlatformError } from "@lapisui/capability-types";
import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
import {
  ContentProviderOperation, ContentUris, ContentValues, LapisHost, Uri, type ContentProviderOperation_Builder, type ContentResolver, type Context, type Cursor,
} from "../../gen/android-full.gen.js";
import { fullApplicationContext } from "./android-bridge.js";
import { MIME_EMAIL, MIME_NAME, MIME_PHONE, editsOf, type Row } from "./android-rows.js";

const READ_CONTACTS = "android.permission.READ_CONTACTS";
const WRITE_CONTACTS = "android.permission.WRITE_CONTACTS";
const PERMISSION_GRANTED = 0;

const AUTHORITY = "com.android.contacts";
const CONTACTS_URI = "content://com.android.contacts/contacts";
const RAW_CONTACTS_URI = "content://com.android.contacts/raw_contacts";
const DATA_URI = "content://com.android.contacts/data";
const PHONE_URI = "content://com.android.contacts/data/phones";
const EMAIL_URI = "content://com.android.contacts/data/emails";

function checkPerm(app: Context): Contract.ContactsPermission {
  const read = app.checkSelfPermission(READ_CONTACTS) === PERMISSION_GRANTED;
  const write = app.checkSelfPermission(WRITE_CONTACTS) === PERMISSION_GRANTED;
  if (read && write) return "granted";
  const asked = LapisHost.permissionAsked(READ_CONTACTS) || LapisHost.permissionAsked(WRITE_CONTACTS);
  return asked ? "denied" : "prompt";
}

function requireGrant(app: Context): void {
  if (checkPerm(app) !== "granted") throw new PlatformError("PERMISSION_DENIED");
}

/** Given, family name, prefix, middle name, suffix; how the given, the middle and the family name are pronounced. */
const NAME_PARTS = ["data2", "data3", "data4", "data5", "data6", "data7", "data8", "data9"];

/** The label of a new row; the API has none to ask for. */
const TYPE: Readonly<Record<string, number | undefined>> = { [MIME_PHONE]: 2 /* TYPE_MOBILE */, [MIME_EMAIL]: 1 /* TYPE_HOME */ };

/** Operations of one batch, each on `uri` with `fill` adding to it. */
class Batch {
  readonly #operations: ContentProviderOperation[] = [];

  add(builder: ContentProviderOperation_Builder | undefined, values: (v: ContentValues) => void, fill: (b: ContentProviderOperation_Builder) => void = () => {}): void {
    if (builder === undefined) throw new PlatformError("INTERNAL");
    const v = ContentValues.init();
    try {
      values(v);
      if (v.size() > 0) void builder.withValues(v)?.close();
      fill(builder);
      const operation = builder.build();
      if (operation === undefined) throw new PlatformError("INTERNAL");
      this.#operations.push(operation);
    } finally {
      void v.close();
      void builder.close();
    }
  }

  /** Throws when one of them fails, and then none has happened. The id of the row that the first one inserted. */
  apply(cr: ContentResolver): bigint | undefined {
    const results = cr.applyBatch(AUTHORITY, this.#operations) ?? [];
    try {
      const uri = results[0]?.uri();
      if (uri === undefined) return undefined;
      try { return ContentUris.parseId(uri); } finally { void uri.close(); }
    } finally {
      for (const result of results) void result?.close();
    }
  }

  close(): void {
    for (const operation of this.#operations) void operation.close();
  }
}

function dataValues(v: ContentValues, mime: string, value: string): void {
  v.putStringString("mimetype", mime);
  v.putStringString("data1", value);
  if (mime === MIME_NAME) v.putStringInteger("is_super_primary", 1); // see updateContact
  const type = TYPE[mime];
  if (type !== undefined) v.putStringInteger("data2", type);
}

/** Every row of a query that must be answered. */
function rowsOf<T>(cursor: Cursor | undefined, read: (c: Cursor) => T): T[] {
  if (cursor === undefined) throw new PlatformError("INTERNAL", "the contacts provider did not answer");
  try {
    const out: T[] = [];
    for (let more = cursor.moveToFirst(); more; more = cursor.moveToNext()) out.push(read(cursor));
    return out;
  } finally {
    closeOwned(cursor);
  }
}

export const getPermission: typeof Contract.getPermission = async () => checkPerm(fullApplicationContext());

export const requestPermission: typeof Contract.requestPermission = async () => {
  const app = fullApplicationContext();
  if (checkPerm(app) === "granted") return "granted";
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [READ_CONTACTS, WRITE_CONTACTS], "request contacts permission");
  return checkPerm(app);
};

export const listContacts: typeof Contract.listContacts = async () => {
  const app = fullApplicationContext();
  if (app.checkSelfPermission(READ_CONTACTS) !== PERMISSION_GRANTED) throw new PlatformError("PERMISSION_DENIED");
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const byId = new Map<string, { displayName: string; phones: string[]; emails: string[] }>();
  const cUri = Uri.parse(CONTACTS_URI);
  const pUri = Uri.parse(PHONE_URI);
  const eUri = Uri.parse(EMAIL_URI);
  if (cUri === undefined || pUri === undefined || eUri === undefined) {
    void cUri?.close(); void pUri?.close(); void eUri?.close(); void cr.close();
    throw new PlatformError("INTERNAL");
  }
  try {
    rowsOf(cr.query(cUri, ["_id", "display_name"], undefined, undefined, "_id ASC"), c => {
      const idIdx = c.getColumnIndex("_id");
      const nameIdx = c.getColumnIndex("display_name");
      if (idIdx < 0 || c.isNull(idIdx)) return;
      const displayName = nameIdx >= 0 && !c.isNull(nameIdx) ? c.getString(nameIdx) ?? "" : "";
      byId.set(String(c.getLong(idIdx)), { displayName, phones: [], emails: [] });
    });
    for (const [uri, field] of [[pUri, "phones"], [eUri, "emails"]] as const) {
      rowsOf(cr.query(uri, ["contact_id", "data1"], undefined, undefined, undefined), c => {
        const cidIdx = c.getColumnIndex("contact_id");
        const valIdx = c.getColumnIndex("data1");
        if (cidIdx < 0 || valIdx < 0 || c.isNull(cidIdx) || c.isNull(valIdx)) return;
        const entry = byId.get(String(c.getLong(cidIdx)));
        const val = c.getString(valIdx);
        if (entry && val !== undefined) entry[field].push(val);
      });
    }
  } finally {
    void cUri.close(); void pUri.close(); void eUri.close(); void cr.close();
  }
  const out: Contract.Contact[] = [];
  for (const [id, entry] of byId) {
    out.push({ id, displayName: entry.displayName, phones: entry.phones, emails: entry.emails });
  }
  return out;
};

export const createContact: typeof Contract.createContact = async data => {
  const app = fullApplicationContext();
  requireGrant(app);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const rawUri = Uri.parse(RAW_CONTACTS_URI);
  const dataUri = Uri.parse(DATA_URI);
  if (rawUri === undefined || dataUri === undefined) {
    void rawUri?.close(); void dataUri?.close(); void cr.close();
    throw new PlatformError("INTERNAL");
  }
  try {
    const batch = new Batch();
    let rawId: bigint | undefined;
    try {
      batch.add(ContentProviderOperation.newInsert(rawUri), v => { v.putNull("account_name"); v.putNull("account_type"); });
      const insert = (mime: string, value: string): void => {
        batch.add(ContentProviderOperation.newInsert(dataUri), v => { dataValues(v, mime, value); }, b => { void b.withValueBackReference("raw_contact_id", 0)?.close(); });
      };
      insert(MIME_NAME, data.displayName);
      for (const phone of data.phones) insert(MIME_PHONE, phone);
      for (const email of data.emails) insert(MIME_EMAIL, email);
      rawId = batch.apply(cr);
    } finally {
      batch.close();
    }
    if (rawId === undefined) throw new PlatformError("INTERNAL", "the contacts provider did not name the new contact");

    // The contact that the provider made of this raw contact, or joined it to: the id that all the other calls take. Without it the
    // caller could not name what was created, so nothing is.
    let contactId: string;
    try {
      const [id] = rowsOf(cr.query(rawUri, ["contact_id"], "_id = ? AND contact_id IS NOT NULL", [String(rawId)], undefined), c => String(c.getLong(0)));
      if (id === undefined) throw new PlatformError("INTERNAL", "the new contact has no id");
      contactId = id;
    } catch (e) {
      cr.delete_(rawUri, "_id = ?", [String(rawId)]);
      throw e;
    }
    return { id: contactId, displayName: data.displayName, phones: [...data.phones], emails: [...data.emails] };
  } finally {
    void rawUri.close(); void dataUri.close(); void cr.close();
  }
};

export const updateContact: typeof Contract.updateContact = async (id, data) => {
  const app = fullApplicationContext();
  requireGrant(app);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const contactsUri = Uri.parse(CONTACTS_URI);
  const dataUri = Uri.parse(DATA_URI);
  if (contactsUri === undefined || dataUri === undefined) {
    void contactsUri?.close(); void dataUri?.close(); void cr.close();
    throw new PlatformError("INTERNAL");
  }
  try {
    const [contact] = rowsOf(cr.query(contactsUri, ["display_name", "name_raw_contact_id"], "_id = ?", [id], undefined),
      c => ({ displayName: c.isNull(0) ? "" : c.getString(0) ?? "", nameRawId: c.isNull(1) ? null : c.getLong(1) }));
    if (contact === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
    const rows = rowsOf(cr.query(dataUri, ["_id", "raw_contact_id", "mimetype", "data1"], "contact_id = ? AND mimetype IN (?,?,?)", [id, MIME_NAME, MIME_PHONE, MIME_EMAIL], "_id ASC"),
      (c): Row => ({ id: c.getLong(0), rawId: c.getLong(1), mime: c.getString(2) ?? "", value: c.getString(3) ?? "" }));
    let nameRawId = contact.nameRawId ?? rows.find(r => r.mime === MIME_NAME)?.rawId ?? rows[0]?.rawId;
    if (nameRawId === undefined) {
      const rawUri = Uri.parse(RAW_CONTACTS_URI);
      if (rawUri === undefined) throw new PlatformError("INTERNAL");
      try {
        [nameRawId] = rowsOf(cr.query(rawUri, ["_id"], "contact_id = ? AND deleted = 0", [id], "_id ASC"), c => c.getLong(0));
      } finally {
        void rawUri.close();
      }
      if (nameRawId === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
    }
    const edits = editsOf({ displayName: contact.displayName, nameRawId, rows }, data);
    if (edits.length === 0) return;
    const batch = new Batch();
    try {
      for (const edit of edits) {
        if (edit.kind === "insert") {
          batch.add(ContentProviderOperation.newInsert(dataUri), v => { v.putStringLong("raw_contact_id", nameRawId); dataValues(v, edit.mime, edit.value); });
          continue;
        }
        // Exactly the row that was read, or the batch fails: another application may have changed the contact since.
        const only = (b: ContentProviderOperation_Builder): void => {
          void b.withSelection("_id = ? AND raw_contact_id = ? AND ifnull(data1, '') = ?", [String(edit.row.id), String(edit.row.rawId), edit.row.value])?.close();
          void b.withExpectedCount(1)?.close();
        };
        if (edit.kind === "delete") batch.add(ContentProviderOperation.newDelete(dataUri), () => {}, only);
        else batch.add(ContentProviderOperation.newUpdate(dataUri), v => {
          v.putStringString("data1", edit.value);
          if (edit.row.mime !== MIME_NAME) return;
          // Of the names of several raw contacts the system shows the one marked so.
          v.putStringInteger("is_super_primary", 1);
          // The provider splits the name into the first five. What it is not told of keeps the old name's, which the contact shows or is sorted by.
          for (const part of NAME_PARTS) v.putNull(part);
        }, only);
      }
      batch.apply(cr);
    } finally {
      batch.close();
    }
  } finally {
    void contactsUri.close(); void dataUri.close(); void cr.close();
  }
};

export const deleteContact: typeof Contract.deleteContact = async id => {
  const app = fullApplicationContext();
  requireGrant(app);
  const cr = app.getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const rawUri = Uri.parse(RAW_CONTACTS_URI);
  if (rawUri === undefined) { void cr.close(); throw new PlatformError("INTERNAL"); }
  try {
    const count = cr.delete_(rawUri, "contact_id = ?", [id]);
    if (count <= 0) throw new PlatformError("UNSUPPORTED_OPTION", `contact not found: ${id}`);
  } finally {
    void rawUri.close(); void cr.close();
  }
};
