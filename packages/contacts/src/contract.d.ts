// The pickers: Android. /full: Android and macOS. iOS, Windows, and the pickers on macOS and the Web reject with NOT_IMPLEMENTED.
// Linux (no system address book) and /full on the Web reject with UNSUPPORTED_OS.
/** One picker grant covers only the requested field. Cancellation returns null. */
export interface ContactSummary { readonly displayName: string }
export interface PhoneSelection extends ContactSummary { readonly phone: string }
export interface EmailSelection extends ContactSummary { readonly email: string }
export declare function pickContact(): Promise<ContactSummary | null>;
export declare function pickPhone(): Promise<PhoneSelection | null>;
export declare function pickEmail(): Promise<EmailSelection | null>;

// /full only
export type ContactsPermission = "prompt" | "denied" | "restricted" | "limited" | "granted";
export interface ContactData extends ContactSummary {
  readonly phones: readonly string[];
  readonly emails: readonly string[];
}
export interface Contact extends ContactData { readonly id: string }
export declare function getPermission(): Promise<ContactsPermission>;
export declare function requestPermission(): Promise<ContactsPermission>;
export declare function listContacts(): Promise<readonly Contact[]>;
export declare function createContact(data: ContactData): Promise<Contact>;
export declare function updateContact(id: string, data: ContactData): Promise<void>;
export declare function deleteContact(id: string): Promise<void>;
