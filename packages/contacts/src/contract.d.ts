// The pickers: Android. /full: Android and macOS. iOS, Windows, and the pickers on macOS and the Web reject with NOT_IMPLEMENTED.
// Linux (no system address book) and /full on the Web reject with UNSUPPORTED_OS.
import type { Permission } from "@lapisui/capability-types";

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
export declare const permission: Permission<ContactsPermission>;
export declare function list(): Promise<readonly Contact[]>;
export declare function create(data: ContactData): Promise<Contact>;
export declare function update(id: string, data: ContactData): Promise<void>;
export declare function remove(id: string): Promise<void>;
