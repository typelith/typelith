// Built by ../android-rows.test.mjs, which makes the contact "Dr. Grace Brewster Hopper Jr." of two raw contacts.
import { getPermission, listContacts, updateContact } from "@lapisui/contacts/full";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  logLine("permission " + await getPermission());
  const mine = async (id?: string) => (await listContacts()).find(c => id === undefined ? c.phones.includes("+15550301") : c.id === id);
  const contact = await mine();
  if (contact === undefined) throw new Error("no contact with +15550301");
  logLine("before " + JSON.stringify([contact.displayName, [...contact.phones].sort()]));
  await updateContact(contact.id, { ...contact, displayName: "Grace Murray" });
  const renamed = await mine(contact.id);
  logLine("renamed " + JSON.stringify([renamed?.displayName, [...renamed?.phones ?? []].sort()]));
  await updateContact(contact.id, { ...renamed!, phones: renamed!.phones.map(p => p === "+15550302" ? "+15550303" : p), emails: ["grace@lith.dev"] });
  const other = (await listContacts()).find(c => c.phones.includes("+15550304"));
  if (other === undefined) throw new Error("no contact with +15550304");
  await updateContact(other.id, { ...other, phones: ["+15550305"] });
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
