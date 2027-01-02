// macOS @lapisui/contacts/full: the Contacts framework through `lith bindgen objc --ffi` (../../gen/macos.gen.ts,
// bindgen/darwin/gen-objc.sh). Only requestPermission() shows the system's dialog: every other call checks the grant
// first. Reading a property that was not fetched raises, so only the keys in KEYS are read.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import { execPath } from "lith:process";
import * as CN from "../../gen/macos.gen.js";
import { keptRows } from "./macos-rows.js";

const KEYS = ["identifier", "givenName", "middleName", "familyName", "organizationName", "phoneNumbers", "emailAddresses"];
// the labels CNLabelPhoneNumberMobile and CNLabelHome stand for
const MOBILE = "_$!<Mobile>!$_";
const HOME = "_$!<Home>!$_";

const mutableCopy = objc.find("CNContact").method("mutableCopy", { arguments: [], return: "CNMutableContact" });

let keyObjects: readonly objc.Instance<"id<CNKeyDescriptor>">[] | undefined;
function keys(): readonly objc.Instance<"id<CNKeyDescriptor>">[] {
  return keyObjects ??= KEYS.map(k => objc.box("NSString", k).as("id<CNKeyDescriptor>"));
}

export async function getPermission(): Promise<Contract.ContactsPermission> {
  switch (CN.CNContactStore.authorizationStatusForEntityType(CN.CNEntityTypeContacts)) {
    case CN.CNAuthorizationStatusNotDetermined: return "prompt";
    case CN.CNAuthorizationStatusAuthorized: return "granted";
    case CN.CNAuthorizationStatusRestricted: return "restricted";
    default: return "denied";
  }
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.ContactsPermission> {
  // the system attributes a program outside a bundle to whoever started it
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "contacts access needs an application bundle");
  using store = CN.CNContactStore.init();
  try {
    await new Promise<boolean>((resolve, reject) => {
      store.requestAccessForEntityTypeCompletionHandler(CN.CNEntityTypeContacts, (granted, error) => {
        if (error !== null) reject(error);
        else resolve(granted);
      });
    });
  } catch (error) {
    // a refusal comes as an error too: what the user chose is the answer
    if (await getPermission() === "prompt") throw objcError(error);
  }
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

async function open(): Promise<CN.CNContactStore> {
  if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED");
  return CN.CNContactStore.init();
}

function nameOf(c: CN.CNContact): string {
  const name = [c.givenName, c.middleName, c.familyName].filter(part => part !== "").join(" ");
  return name !== "" ? name : c.organizationName;
}

function numberOf(row: CN.CNLabeledValue): string {
  using val = row.value;
  using number = new CN.CNPhoneNumber(val.as("CNPhoneNumber"));
  return number.stringValue;
}

function emailOf(row: CN.CNLabeledValue): string {
  using val = row.value;
  return val.as("NSString");
}

function values(items: readonly CN.CNLabeledValue[], of: (row: CN.CNLabeledValue) => string): string[] {
  const out: string[] = [];
  for (const row of items) {
    using r = row;
    out.push(of(r));
  }
  return out;
}

function read(c: CN.CNContact): Contract.Contact {
  const phones = values(c.phoneNumbers, numberOf);
  const emails = values(c.emailAddresses, emailOf);
  return { id: c.identifier, displayName: nameOf(c), phones, emails };
}

export async function listContacts(): Promise<readonly Contract.Contact[]> {
  using store = await open();
  const out = new Map<string, Contract.Contact>();
  try {
    for (const container of store.containersMatchingPredicateError(null) ?? []) {
      using c = container;
      using predicate = CN.CNContact.predicateForContactsInContainerWithIdentifier(c.identifier);
      for (const contact of store.unifiedContactsMatchingPredicateKeysToFetchError(predicate, keys()) ?? []) {
        using item = contact;
        const row = read(item);
        out.set(row.id, row);
      }
    }
  } catch (error) {
    throw objcError(error);
  }
  return [...out.values()];
}
listContacts satisfies typeof Contract.listContacts;

/** The rows to set for `wanted`, made from the contact's `old` ones; `undefined` when they are the same. */
function rows(
  old: readonly CN.CNLabeledValue[],
  of: (row: CN.CNLabeledValue) => string,
  wanted: readonly string[],
  make: (text: string) => CN.CNLabeledValue,
  edit: (row: CN.CNLabeledValue, text: string) => CN.CNLabeledValue,
): { set: readonly CN.CNLabeledValue[] | undefined; [Symbol.dispose](): void } {
  const kept = keptRows(old.map(of), wanted);
  const made: CN.CNLabeledValue[] = [];
  const set = kept?.map((k, i) => {
    const row = k.from === undefined ? undefined : old[k.from]!;
    if (row !== undefined && !k.changed) return row;
    const next = row === undefined ? make(wanted[i]!) : edit(row, wanted[i]!);
    made.push(next);
    return next;
  });
  return {
    set,
    [Symbol.dispose]() { for (const row of [...old, ...made]) row.close(); },
  };
}

function withNumber<T>(text: string, use: (number: CN.CNPhoneNumber) => T): T {
  using number = CN.CNPhoneNumber.phoneNumberWithStringValue(text);
  if (number === null) throw new PlatformError("UNSUPPORTED_OPTION", `invalid phone number ${text}`);
  return use(number);
}

/** Writes what of `data` differs from `before` (absent: a new contact) into `c`. */
function fill(c: CN.CNMutableContact, data: Contract.ContactData, before?: CN.CNContact): void {
  // the contract has one name: a changed one is kept whole, an unchanged one keeps its parts
  if (before === undefined || nameOf(before) !== data.displayName) {
    c.givenName = data.displayName;
    c.middleName = "";
    c.familyName = "";
  }
  using phones = rows(before?.phoneNumbers ?? [], numberOf, data.phones,
    text => withNumber(text, n => CN.CNLabeledValue.labeledValueWithLabelValue(MOBILE, n)),
    (row, text) => withNumber(text, n => row.labeledValueBySettingValue(n)));
  using emails = rows(before?.emailAddresses ?? [], emailOf, data.emails,
    text => CN.CNLabeledValue.labeledValueWithLabelValue(HOME, text),
    (row, text) => row.labeledValueBySettingValue(text));
  if (phones.set !== undefined) c.phoneNumbers = phones.set;
  if (emails.set !== undefined) c.emailAddresses = emails.set;
}

export async function createContact(data: Contract.ContactData): Promise<Contract.Contact> {
  using store = await open();
  using contact = CN.CNMutableContact.init();
  fill(contact, data);
  using request = CN.CNSaveRequest.init();
  request.addContactToContainerWithIdentifier(contact, null);
  try { store.executeSaveRequestError(request); } catch (error) { throw objcError(error); }
  return { ...data, id: contact.identifier };
}
createContact satisfies typeof Contract.createContact;

/** Saves what `change` asks of a mutable copy of the contact `id`. */
async function save(id: string, change: (copy: CN.CNMutableContact, request: CN.CNSaveRequest, contact: CN.CNContact) => void): Promise<void> {
  using store = await open();
  let contact: CN.CNContact | null;
  try { contact = store.unifiedContactWithIdentifierKeysToFetchError(id, keys()); } catch (error) { throw objcError(error); }
  if (contact === null) throw new PlatformError("INTERNAL", `no contact ${id}`);
  using c = contact;
  using copy = new CN.CNMutableContact(mutableCopy(c));
  using request = CN.CNSaveRequest.init();
  change(copy, request, c);
  try { store.executeSaveRequestError(request); } catch (error) { throw objcError(error); }
}

export async function updateContact(id: string, data: Contract.ContactData): Promise<void> {
  await save(id, (copy, request, contact) => { fill(copy, data, contact); request.updateContact(copy); });
}
updateContact satisfies typeof Contract.updateContact;

export async function deleteContact(id: string): Promise<void> {
  await save(id, (copy, request) => { request.deleteContact(copy); });
}
deleteContact satisfies typeof Contract.deleteContact;
