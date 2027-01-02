// What the macOS hosts do with what the frameworks answer, against frameworks made of plain objects: nothing native,
// and nothing of the machine's own contacts, calendar or radio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const data = (source) => "data:text/javascript," + encodeURIComponent(source);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "lith:process") return { shortCircuit: true, url: data('export const execPath = "/a.app/Contents/MacOS/a";') };
    if (specifier === "lith:ffi") return { shortCircuit: true, url: data('class ObjcError extends Error { constructor(d, c, m = "") { super(m); this.domain = d; this.code = c; } } export const objc = { ObjcError, box: (_t, v) => ({ as: () => v }), find: (cls) => ({ staticProperty: () => ({}), method: (sel) => (obj) => globalThis.fakes.objcMethods?.[cls + ":" + sel]?.(obj) }) };') };
    const gen = /gen\/macos\.gen\.js$/.test(specifier) && /packages\/([a-z]+)\//.exec(context.parentURL)?.[1];
    if (gen) return { shortCircuit: true, url: data(`const fake = globalThis.fakes.${gen};\n` +
      Object.keys(globalThis.fakes[gen]).map((name) => `export const ${name} = fake.${name};`).join("\n")) };
    if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.includes("/src/")) return next(specifier.slice(0, -3) + ".ts", context);
    return next(specifier, context);
  },
});
globalThis.fakes = {};
const host = (path) => import(new URL(`../../${path}`, import.meta.url));
const handle = (members) => Object.assign(members, { close() {}, [Symbol.dispose]() {}, async [Symbol.asyncDispose]() {} });

const boxed = (value) => handle({ as: () => value });
const number = (text) => handle({ stringValue: text });
const phone = (label, text) => handle({ label, value: boxed(number(text)), labeledValueBySettingValue: (n) => phone(label, n.stringValue) });
const email = (label, text) => handle({ label, value: boxed(text), labeledValueBySettingValue: (t) => email(label, t) });
const ada = { givenName: "Ada", middleName: "B.", familyName: "Lovelace", phones: [["work", "1"], ["home", "2"]], emails: [["work", "a@x"]] };
/** What the store was asked to write: only what the host set. */
let written;
globalThis.fakes.objcMethods = {
  "CNContact:mutableCopy": () => handle({
    set givenName(v) { written.givenName = v; },
    set middleName(v) { written.middleName = v; },
    set familyName(v) { written.familyName = v; },
    set phoneNumbers(rows) { written.phones = rows.map((r) => [r.label, r.value.as().stringValue]); },
    set emailAddresses(rows) { written.emails = rows.map((r) => [r.label, r.value.as()]); },
  }),
};
globalThis.fakes.contacts = {
  CNEntityTypeContacts: 0n, CNAuthorizationStatusNotDetermined: 0n, CNAuthorizationStatusRestricted: 1n,
  CNAuthorizationStatusDenied: 2n, CNAuthorizationStatusAuthorized: 3n,
  CNContactStore: {
    status: 3n,
    authorizationStatusForEntityType() { return this.status; },
    init() {
      return handle({
        requestAccessForEntityTypeCompletionHandler(_type, cb) { globalThis.fakes.contacts.CNContactStore.status = 2n; cb(false, new Error("CNErrorDomain 100")); },
        unifiedContactWithIdentifierKeysToFetchError: () => handle({
          givenName: ada.givenName, middleName: ada.middleName, familyName: ada.familyName, organizationName: "",
          phoneNumbers: ada.phones.map(([l, v]) => phone(l, v)), emailAddresses: ada.emails.map(([l, v]) => email(l, v)),
        }),
        executeSaveRequestError() { return true; },
      });
    },
  },
  CNMutableContact: class { constructor(o) { return o; } },
  CNSaveRequest: { init: () => handle({ updateContact() {} }) },
  CNPhoneNumber: class { constructor(o) { return o; } static phoneNumberWithStringValue = number; },
  CNLabeledValue: { labeledValueWithLabelValue: (label, v) => typeof v === "string" ? email(label, v) : phone(label, v.stringValue) },
  CNContact: {}, CNContainer: {},
};

test("macOS update writes the fields that changed, and a kept row keeps its label", async () => {
  const contacts = await host("contacts/src/host/full/macos.ts");
  const same = { displayName: "Ada B. Lovelace", phones: ["1", "2"], emails: ["a@x"] };
  written = {};
  await contacts.update("id", same);
  assert.deepEqual(written, {});
  written = {};
  await contacts.update("id", { ...same, phones: ["1", "3"] });
  assert.deepEqual(written, { phones: [["work", "1"], ["home", "3"]] });
  written = {};
  await contacts.update("id", { ...same, displayName: "Ada King", emails: ["a@x", "b@x"] });
  assert.deepEqual(written, { givenName: "Ada King", middleName: "", familyName: "", emails: [["work", "a@x"], ["_$!<Home>!$_", "b@x"]] });
});

test("a refusal that comes as an error is answered as denied: contacts, calendar, notifications", async () => {
  const contacts = await host("contacts/src/host/full/macos.ts");
  globalThis.fakes.contacts.CNContactStore.status = 0n;
  assert.equal(await contacts.permission.request(), "denied");

  let calendarStatus = 0n;
  globalThis.fakes.calendar = {
    EKEntityTypeEvent: 0n, EKAuthorizationStatusNotDetermined: 0n, EKAuthorizationStatusRestricted: 1n,
    EKAuthorizationStatusDenied: 2n, EKAuthorizationStatusFullAccess: 3n, EKAuthorizationStatusWriteOnly: 4n,
    EKSpanThisEvent: 0n, EKSpanFutureEvents: 1n, EKEvent: {}, NSDate: {},
    EKEventStore: {
      authorizationStatusForEntityType: () => calendarStatus,
      init: () => handle({ requestFullAccessToEventsWithCompletion(cb) { calendarStatus = 2n; cb(false, new Error("EKErrorDomain")); } }),
    },
  };
  assert.equal(await (await host("calendar/src/host/full/macos.ts")).permission.request(), "denied");

  let noticeStatus = 0n;
  const center = handle({
    getNotificationSettingsWithCompletionHandler(cb) { cb(handle({ authorizationStatus: noticeStatus })); },
    requestAuthorizationWithOptionsCompletionHandler(_opts, cb) { noticeStatus = 1n; cb(false, new Error("UNErrorDomain 1")); },
    delegate: null,
  });
  globalThis.fakes.notifications = {
    UNAuthorizationOptionBadge: 1n, UNAuthorizationOptionSound: 2n, UNAuthorizationOptionAlert: 4n,
    UNNotificationPresentationOptionSound: 2n, UNNotificationPresentationOptionList: 8n, UNNotificationPresentationOptionBanner: 16n,
    UNUserNotificationCenter: { currentNotificationCenter: () => center },
    UNNotificationSettings: class { constructor(o) { return o; } },
  };
  assert.equal(await (await host("notifications/src/host/macos.ts")).permission.request(), "denied");
});

test("a macOS scan that fails gives the manager back", async () => {
  let listening = false;
  globalThis.fakes.bluetooth = {
    CBManagerAuthorizationDenied: 2n, CBManagerAuthorizationRestricted: 1n,
    CBManagerStatePoweredOn: 5n, CBManagerStateUnauthorized: 3n, CBManagerStatePoweredOff: 4n, CBManagerStateUnsupported: 2n,
    CBCharacteristicWriteWithResponse: 0n,
    CBCentralManager: { getAuthorization: async () => 3n, async init() {
      return handle({
        async setDelegate(d) { listening = d !== null; },
        getState: async () => 5n,
        async scanForPeripheralsWithServicesOptions() { throw new Error("refused"); },
        async stopScan() {},
      });
    } },
    implementCBCentralManagerDelegate: () => handle({ ref() { return this; } }),
    implementCBPeripheralDelegate: () => handle({ ref() { return this; } }),
    CBUUID: {},
  };
  const bluetooth = await host("bluetooth/src/host/macos.ts");
  const feed = bluetooth.scan();
  await assert.rejects(feed[Symbol.asyncIterator]().next(), /refused/);
  assert.equal(listening, false);
});
