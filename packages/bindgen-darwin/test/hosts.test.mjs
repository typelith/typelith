// What the macOS hosts do with what the frameworks answer, against frameworks made of plain objects: nothing native,
// and nothing of the machine's own contacts, calendar or radio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const data = (source) => "data:text/javascript," + encodeURIComponent(source);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "lith:process") return { shortCircuit: true, url: data('export const execPath = "/a.app/Contents/MacOS/a";') };
    if (specifier === "@typelith/bindgen-darwin") return { shortCircuit: true, url: data("export const swiftTransport = () => ({});") };
    const gen = /gen\/macos\.gen\.js$/.test(specifier) && /packages\/([a-z]+)\//.exec(context.parentURL)?.[1];
    if (gen) return { shortCircuit: true, url: data(`const fake = globalThis.fakes.${gen}; export const installTransport = () => {};\n` +
      Object.keys(globalThis.fakes[gen]).map((name) => `export const ${name} = fake.${name};`).join("\n")) };
    if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.includes("/src/")) return next(specifier.slice(0, -3) + ".ts", context);
    return next(specifier, context);
  },
});
globalThis.fakes = {};
const host = (path) => import(new URL(`../../${path}`, import.meta.url));
const handle = (members) => ({ async close() {}, async [Symbol.asyncDispose]() {}, ...members });

const number = (text) => handle({ stringValue: () => text });
const phone = (label, text) => handle({ label, value: () => number(text), settingValue: (n) => phone(label, n.stringValue()) });
const email = (label, text) => handle({ label, value: () => text, settingValue: (t) => email(label, t) });
const ada = { givenName: "Ada", middleName: "B.", familyName: "Lovelace", phones: [["work", "1"], ["home", "2"]], emails: [["work", "a@x"]] };
/** What the store was asked to write: only what the host set. */
let written;
globalThis.fakes.contacts = {
  CNContactStore: {
    status: "authorized",
    authorizationStatus() { return { kind: this.status }; },
    init() {
      return handle({
        async requestAccess() { globalThis.fakes.contacts.CNContactStore.status = "denied"; throw new Error("CNErrorDomain 100"); },
        unifiedContact: () => handle({
          givenName: () => ada.givenName, middleName: () => ada.middleName, familyName: () => ada.familyName, organizationName: () => "",
          phoneNumbers: () => ada.phones.map(([l, v]) => phone(l, v)), emailAddresses: () => ada.emails.map(([l, v]) => email(l, v)),
        }),
        execute() {},
      });
    },
  },
  Lith_Mutable_CNContact: { of: () => handle({
    setGivenName: (v) => { written.givenName = v; }, setMiddleName: (v) => { written.middleName = v; }, setFamilyName: (v) => { written.familyName = v; },
    setPhoneNumbers: (rows) => { written.phones = rows.map((r) => [r.label, r.value().stringValue()]); },
    setEmailAddresses: (rows) => { written.emails = rows.map((r) => [r.label, r.value()]); },
  }) },
  CNSaveRequest: { init: () => handle({ update() {} }) },
  CNPhoneNumber: { initStringValue: number },
  CNLabeledValue_CNPhoneNumber: { init: (label, n) => phone(label, n.stringValue()) },
  CNLabeledValue_NSString: { init: email },
  CNContact: {}, CNMutableContact: {}, CNContainer: {},
};

test("macOS updateContact writes the fields that changed, and a kept row keeps its label", async () => {
  const contacts = await host("contacts/src/host/full/macos.ts");
  const same = { displayName: "Ada B. Lovelace", phones: ["1", "2"], emails: ["a@x"] };
  written = {};
  await contacts.updateContact("id", same);
  assert.deepEqual(written, {});
  written = {};
  await contacts.updateContact("id", { ...same, phones: ["1", "3"] });
  assert.deepEqual(written, { phones: [["work", "1"], ["home", "3"]] });
  written = {};
  await contacts.updateContact("id", { ...same, displayName: "Ada King", emails: ["a@x", "b@x"] });
  assert.deepEqual(written, { givenName: "Ada King", middleName: "", familyName: "", emails: [["work", "a@x"], ["_$!<Home>!$_", "b@x"]] });
});

test("a refusal that comes as an error is answered as denied: contacts, calendar, notifications", async () => {
  const contacts = await host("contacts/src/host/full/macos.ts");
  globalThis.fakes.contacts.CNContactStore.status = "notDetermined";
  assert.equal(await contacts.requestPermission(), "denied");

  let calendarStatus = "notDetermined";
  globalThis.fakes.calendar = { EKEvent: {}, EKEventStore: {
    authorizationStatus: () => ({ kind: calendarStatus }),
    init: () => handle({ async requestFullAccessToEvents() { calendarStatus = "denied"; throw new Error("EKErrorDomain"); } }),
  } };
  assert.equal(await (await host("calendar/src/host/full/macos.ts")).requestPermission(), "denied");

  let noticeStatus = "notDetermined";
  const center = handle({
    async notificationSettings() { return handle({ authorizationStatus: () => ({ kind: noticeStatus }) }); },
    async requestAuthorization() { noticeStatus = "denied"; throw new Error("UNErrorDomain 1"); },
    setDelegate() {},
  });
  globalThis.fakes.notifications = { UNUserNotificationCenter: { current: () => center }, UNAuthorizationOptions: { init: () => handle({}) },
    UNNotificationPresentationOptions: { init: () => handle({}) }, Lith_UNUserNotificationCenterDelegate: { init: () => handle({}) } };
  assert.equal(await (await host("notifications/src/host/macos.ts")).requestPermission(), "denied");
});

test("a macOS scan that fails gives the manager back", async () => {
  let listening = false;
  globalThis.fakes.bluetooth = {
    CBCentralManager: { authorization: () => ({ kind: "allowedAlways" }), async init() {
      return handle({
        async setDelegate(d) { listening = d !== undefined; },
        state: () => ({ kind: "poweredOn" }),
        async scanForPeripherals() { throw new Error("refused"); },
        async stopScan() {},
      });
    } },
    Lith_CBCentralManagerDelegate: { init: () => handle({}) },
    Lith_CBPeripheralDelegate: {}, CBUUID: {},
  };
  const bluetooth = await host("bluetooth/src/host/macos.ts");
  await assert.rejects(bluetooth.scan(), /refused/);
  assert.equal(listening, false);
});
