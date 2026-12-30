// macOS @lapisui/contacts/full: the Contacts framework through `lith bindgen swift` (../../gen/macos.gen.ts,
// bindgen/darwin/gen-swift.sh) and @typelith/bindgen-darwin. Only requestPermission() shows the system's dialog: every other call
// checks the grant first. Reading a property that was not fetched raises, so only the keys in KEYS are read.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as CN from "../../gen/macos.gen.js";
import { keptRows } from "./macos-rows.js";

const KEYS = ["identifier", "givenName", "middleName", "familyName", "organizationName", "phoneNumbers", "emailAddresses"];
// the labels CNLabelPhoneNumberMobile and CNLabelHome stand for
const MOBILE = "_$!<Mobile>!$_";
const HOME = "_$!<Home>!$_";

let installed = false;
function install(): void {
  if (!installed) { CN.installTransport(swiftTransport("Contacts")); installed = true; }
}

export async function getPermission(): Promise<Contract.ContactsPermission> {
  install();
  const kind = CN.CNContactStore.authorizationStatus({ kind: "contacts" }).kind;
  return kind === "notDetermined" ? "prompt" : kind === "authorized" ? "granted" : kind;
}
getPermission satisfies typeof Contract.getPermission;

export async function requestPermission(): Promise<Contract.ContactsPermission> {
  install();
  // the system attributes a program outside a bundle to whoever started it
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "contacts access needs an application bundle");
  await using store = CN.CNContactStore.init();
  try {
    await store.requestAccess({ kind: "contacts" });
  } catch (error) {
    // a refusal comes as an error too: what the user chose is the answer
    if (await getPermission() === "prompt") throw error;
  }
  return getPermission();
}
requestPermission satisfies typeof Contract.requestPermission;

async function open(): Promise<CN.CNContactStore> {
  if (await getPermission() !== "granted") throw new PlatformError("PERMISSION_DENIED");
  return CN.CNContactStore.init();
}

function nameOf(c: CN.CNContact): string {
  const name = [c.givenName(), c.middleName(), c.familyName()].filter(part => part !== "").join(" ");
  return name !== "" ? name : c.organizationName();
}

async function values<T extends CN.CNLabeledValue_CNPhoneNumber | CN.CNLabeledValue_NSString>(rows: readonly T[], of: (row: T) => string): Promise<string[]> {
  const out: string[] = [];
  for (const row of rows) { out.push(of(row)); await row.close(); }
  return out;
}

async function read(c: CN.CNContact): Promise<Contract.Contact> {
  const phones = await values(c.phoneNumbers(), numberOf);
  const emails = await values(c.emailAddresses(), row => row.value());
  return { id: c.identifier(), displayName: nameOf(c), phones, emails };
}

export async function listContacts(): Promise<readonly Contract.Contact[]> {
  await using store = await open();
  const out = new Map<string, Contract.Contact>();
  for (const container of store.containers(undefined)) {
    await using predicate = CN.CNContact.predicateForContactsInContainer(container.identifier());
    await container.close();
    for (const contact of store.unifiedContacts(predicate, KEYS)) {
      const row = await read(contact);
      out.set(row.id, row);
      await contact.close();
    }
  }
  return [...out.values()];
}
listContacts satisfies typeof Contract.listContacts;

/** The rows to set for `wanted`, made from the contact's `old` ones; `undefined` when they are the same. */
async function rows<T extends { close(): Promise<void> }>(old: readonly T[], of: (row: T) => string, wanted: readonly string[],
  make: (text: string) => T, edit: (row: T, text: string) => T): Promise<{ set: readonly T[] | undefined; close(): Promise<void> }> {
  const kept = keptRows(old.map(of), wanted);
  const made: T[] = [];
  const set = kept?.map((k, i) => {
    const row = k.from === undefined ? undefined : old[k.from]!;
    if (row !== undefined && !k.changed) return row;
    const next = row === undefined ? make(wanted[i]!) : edit(row, wanted[i]!);
    made.push(next);
    return next;
  });
  return { set, async close() { for (const row of [...old, ...made]) await row.close(); } };
}

function numberOf(row: CN.CNLabeledValue_CNPhoneNumber): string {
  const number = row.value();
  const text = number.stringValue();
  void number.close();
  return text;
}

function withNumber<T>(text: string, use: (number: CN.CNPhoneNumber) => T): T {
  const number = CN.CNPhoneNumber.initStringValue(text);
  const out = use(number);
  void number.close();
  return out;
}

/** Writes what of `data` differs from `before` (absent: a new contact) into `c`. */
async function fill(c: CN.CNMutableContact, data: Contract.ContactData, before?: CN.CNContact): Promise<void> {
  // the contract has one name: a changed one is kept whole, an unchanged one keeps its parts
  if (before === undefined || nameOf(before) !== data.displayName) {
    c.setGivenName(data.displayName);
    c.setMiddleName("");
    c.setFamilyName("");
  }
  const phones = await rows(before?.phoneNumbers() ?? [], numberOf, data.phones,
    text => withNumber(text, n => CN.CNLabeledValue_CNPhoneNumber.init(MOBILE, n)),
    (row, text) => withNumber(text, n => row.settingValue(n)));
  const emails = await rows(before?.emailAddresses() ?? [], row => row.value(), data.emails,
    text => CN.CNLabeledValue_NSString.init(HOME, text), (row, text) => row.settingValue(text));
  if (phones.set !== undefined) c.setPhoneNumbers(phones.set);
  if (emails.set !== undefined) c.setEmailAddresses(emails.set);
  await phones.close();
  await emails.close();
}

export async function createContact(data: Contract.ContactData): Promise<Contract.Contact> {
  await using store = await open();
  await using contact = CN.CNMutableContact.init();
  await fill(contact, data);
  await using request = CN.CNSaveRequest.init();
  request.add(contact, undefined);
  store.execute(request);
  return { ...data, id: contact.identifier() };
}
createContact satisfies typeof Contract.createContact;

/** Saves what `change` asks of a mutable copy of the contact `id`. */
async function save(id: string, change: (copy: CN.CNMutableContact, request: CN.CNSaveRequest, contact: CN.CNContact) => Promise<void>): Promise<void> {
  await using store = await open();
  await using contact = store.unifiedContact(id, KEYS);
  await using copy = CN.Lith_Mutable_CNContact.of(contact);
  await using request = CN.CNSaveRequest.init();
  await change(copy, request, contact);
  store.execute(request);
}

export async function updateContact(id: string, data: Contract.ContactData): Promise<void> {
  await save(id, async (copy, request, contact) => { await fill(copy, data, contact); request.update(copy); });
}
updateContact satisfies typeof Contract.updateContact;

export async function deleteContact(id: string): Promise<void> {
  await save(id, async (copy, request) => { request.delete_(copy); });
}
deleteContact satisfies typeof Contract.deleteContact;
