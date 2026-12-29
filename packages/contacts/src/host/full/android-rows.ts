// What updateContact changes of a contact, row by row (data of ContactsContract). A contact joins the raw contacts of several accounts and
// a row holds more than the value the API shows (a phone's "work" label, "preferred"), so a row whose value stays is not touched, and one
// whose value changed keeps the rest.
import type { ContactData } from "../../contract.d.ts";

export const MIME_NAME = "vnd.android.cursor.item/name";
export const MIME_PHONE = "vnd.android.cursor.item/phone_v2";
export const MIME_EMAIL = "vnd.android.cursor.item/email_v2";

export interface Row { readonly id: bigint; readonly rawId: bigint; readonly mime: string; readonly value: string }
/** The rows as they were read. The name is the one `nameRawId` gives, or, without a name row there, whatever the system shows instead. */
export interface Rows { readonly displayName: string; readonly nameRawId: bigint; readonly rows: readonly Row[] }
export type Edit =
  | { readonly kind: "insert"; readonly mime: string; readonly value: string }
  | { readonly kind: "update"; readonly row: Row; readonly value: string }
  | { readonly kind: "delete"; readonly row: Row };

/** New rows belong to the raw contact that names the contact. */
export function editsOf(now: Rows, data: ContactData): Edit[] {
  const edits: Edit[] = [];
  if (data.displayName !== now.displayName) {
    const row = now.rows.find(r => r.mime === MIME_NAME && r.rawId === now.nameRawId);
    if (row === undefined) edits.push({ kind: "insert", mime: MIME_NAME, value: data.displayName });
    else if (data.displayName === "") edits.push({ kind: "delete", row });
    else edits.push({ kind: "update", row, value: data.displayName });
  }
  for (const [mime, wanted] of [[MIME_PHONE, data.phones], [MIME_EMAIL, data.emails]] as const) {
    const left = now.rows.filter(r => r.mime === mime), added: string[] = [];
    for (const value of wanted) {
      const at = left.findIndex(r => r.value === value);
      if (at >= 0) left.splice(at, 1);
      else added.push(value);
    }
    // As many gone as new: they were edited in place. Otherwise nothing tells which became which.
    if (left.length === added.length) left.forEach((row, i) => edits.push({ kind: "update", row, value: added[i]! }));
    else {
      for (const row of left) edits.push({ kind: "delete", row });
      for (const value of added) edits.push({ kind: "insert", mime, value });
    }
  }
  return edits;
}
