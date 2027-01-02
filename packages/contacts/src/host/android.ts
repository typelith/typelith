// Android: @lapisui/contacts main entry over `jni` of `lith:ffi`: zero-permission single-field contact pickers via ACTION_PICK.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application, launchActivityForResult } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { Context, Intent, Uri } from "../gen/android.gen.js";

const RESULT_OK = -1;
const CONTACTS_URI = "content://com.android.contacts/contacts";
const PHONE_URI = "content://com.android.contacts/data/phones";
const EMAIL_URI = "content://com.android.contacts/data/emails";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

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
  using cr = app().getContentResolver();
  if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  using cursor = await cr.query(uri, [...columns], null, null, null);
  if (cursor === null) throw missing();
  try {
    if (!cursor.moveToFirst()) throw missing();
    return columns.map(col => {
      const idx = cursor.getColumnIndex(col);
      return idx >= 0 && !cursor.isNull(idx) ? cursor.getString(idx) : null;
    });
  } finally {
    cursor.close_();
  }
}

export const pickContact: typeof Contract.pickContact = async () => {
  try {
    using uri = await pickUri(CONTACTS_URI);
    if (uri === null) return null;
    const [displayName] = await queryFields(uri, ["display_name"]);
    return { displayName: displayName ?? "" };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const pickPhone: typeof Contract.pickPhone = async () => {
  try {
    using uri = await pickUri(PHONE_URI);
    if (uri === null) return null;
    const [displayName, phone] = await queryFields(uri, ["display_name", "data1"]);
    if (phone === null || phone === undefined) throw missing();
    return { displayName: displayName ?? "", phone };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

export const pickEmail: typeof Contract.pickEmail = async () => {
  try {
    using uri = await pickUri(EMAIL_URI);
    if (uri === null) return null;
    const [displayName, email] = await queryFields(uri, ["display_name", "data1"]);
    if (email === null || email === undefined) throw missing();
    return { displayName: displayName ?? "", email };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};
