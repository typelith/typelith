// Android: @lapisui/contacts main entry: zero-permission single-field contact pickers via ACTION_PICK.
import type * as Contract from "../contract.d.ts";
import { closeOwned, PlatformError } from "@lapisui/capability-types";
import { Intent, LapisHost, Uri } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";

const ACTION_PICK = "android.intent.action.PICK";
const RESULT_OK = -1;
const CONTACTS_URI = "content://com.android.contacts/contacts";
const PHONE_URI = "content://com.android.contacts/data/phones";
const EMAIL_URI = "content://com.android.contacts/data/emails";

async function pickUri(collectionUri: string): Promise<Uri | null> {
  applicationContext();
  const base = Uri.parse(collectionUri);
  if (base === undefined) throw new PlatformError("INTERNAL");
  const intent = Intent.initStringUri(ACTION_PICK, base);
  void base.close();
  try {
    return await new Promise<Uri | null>((resolve, reject) => {
      const started = LapisHost.launchIntentForResult(intent, (resultCode, data, error) => {
        try {
          if (error !== undefined && error !== "") {
            reject(new PlatformError("HARDWARE_UNAVAILABLE", error));
            return;
          }
          if (resultCode !== RESULT_OK || data === undefined) {
            resolve(null);
            return;
          }
          const uri = data.getData();
          if (uri === undefined) reject(missing());
          else resolve(uri);
        } finally {
          if (data !== undefined) void data.close();
        }
      });
      if (!started) reject(new PlatformError("INTERNAL", "no foreground Activity to launch contact picker"));
    });
  } finally {
    void intent.close();
  }
}

function queryFields(uri: Uri, columns: readonly string[]): (string | undefined)[] {
  const cr = applicationContext().getContentResolver();
  if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  try {
    const cursor = cr.query(uri, columns, undefined, undefined, undefined);
    if (cursor === undefined) throw missing();
    try {
      if (!cursor.moveToFirst()) throw missing();
      return columns.map(col => {
        const idx = cursor.getColumnIndex(col);
        return idx >= 0 && !cursor.isNull(idx) ? cursor.getString(idx) : undefined;
      });
    } finally {
      closeOwned(cursor);
    }
  } finally {
    void cr.close();
  }
}

/** The user has chosen, so null (cancelled) would be wrong. */
const missing = (): PlatformError => new PlatformError("INTERNAL", "the contacts provider did not give the chosen entry");

export const pickContact: typeof Contract.pickContact = async () => {
  const uri = await pickUri(CONTACTS_URI);
  if (uri === null) return null;
  try {
    const [displayName] = queryFields(uri, ["display_name"]);
    return { displayName: displayName ?? "" };
  } finally {
    void uri.close();
  }
};

export const pickPhone: typeof Contract.pickPhone = async () => {
  const uri = await pickUri(PHONE_URI);
  if (uri === null) return null;
  try {
    const [displayName, phone] = queryFields(uri, ["display_name", "data1"]);
    if (phone === undefined) throw missing();
    return { displayName: displayName ?? "", phone };
  } finally {
    void uri.close();
  }
};

export const pickEmail: typeof Contract.pickEmail = async () => {
  const uri = await pickUri(EMAIL_URI);
  if (uri === null) return null;
  try {
    const [displayName, email] = queryFields(uri, ["display_name", "data1"]);
    if (email === undefined) throw missing();
    return { displayName: displayName ?? "", email };
  } finally {
    void uri.close();
  }
};
