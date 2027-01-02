// Android: @lapisui/contacts main entry over `jni` of `lith:ffi`: zero-permission single-field contact pickers via ACTION_PICK.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { cursorString, withCursor } from "@typelith/bindgen-android/closeable";
import { application, launchActivityForResult } from "@typelith/bindgen-android/context";
import { javaCallAsync } from "@typelith/bindgen-android/errors";
import { Context, Intent, Uri } from "../gen/android.gen.js";

const RESULT_OK = -1;
const CONTACTS_URI = "content://com.android.contacts/contacts";
const PHONE_URI = "content://com.android.contacts/data/phones";
const EMAIL_URI = "content://com.android.contacts/data/emails";

/** The user has chosen, so null (cancelled) would be wrong. */
const missing = (): PlatformError => new PlatformError("INTERNAL", "the contacts provider did not give the chosen entry");

async function pickUri(collectionUri: string): Promise<Uri | null> {
  application();
  using base = Uri.parse(collectionUri);
  if (base === null) throw new PlatformError("INTERNAL");
  using intent = Intent.create(Intent.ACTION_PICK, base);
  const res = await launchActivityForResult(intent, "launch contact picker", "HARDWARE_UNAVAILABLE");
  if (res.resultCode !== RESULT_OK || res.data === null) {
    res.data?.close();
    return null;
  }
  using data = new Intent(res.data);
  const uri = data.getData();
  if (uri === null) throw missing();
  return uri;
}

async function queryFields(uri: Uri, columns: readonly string[]): Promise<(string | null)[]> {
  using cr = new Context(application()).getContentResolver();
  if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return withCursor(await cr.query(uri, [...columns], null, null, null), c => {
    if (!c.moveToFirst()) throw missing();
    return columns.map(col => cursorString(c, col));
  }, () => { throw missing(); });
}

export const pickContact: typeof Contract.pickContact = () => javaCallAsync(async () => {
  using uri = await pickUri(CONTACTS_URI);
  if (uri === null) return null;
  const [displayName] = await queryFields(uri, ["display_name"]);
  return { displayName: displayName ?? "" };
});

export const pickPhone: typeof Contract.pickPhone = () => javaCallAsync(async () => {
  using uri = await pickUri(PHONE_URI);
  if (uri === null) return null;
  const [displayName, phone] = await queryFields(uri, ["display_name", "data1"]);
  if (phone === null || phone === undefined) throw missing();
  return { displayName: displayName ?? "", phone };
});

export const pickEmail: typeof Contract.pickEmail = () => javaCallAsync(async () => {
  using uri = await pickUri(EMAIL_URI);
  if (uri === null) return null;
  const [displayName, email] = await queryFields(uri, ["display_name", "data1"]);
  if (email === null || email === undefined) throw missing();
  return { displayName: displayName ?? "", email };
});
