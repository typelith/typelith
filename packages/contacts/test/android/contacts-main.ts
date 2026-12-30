// E2E program for @lapisui/contacts (0-perm pickContact) and /full (ContactsContract CRUD).
import { pickContact } from "@lapisui/contacts";
import { createContact, deleteContact, getPermission, listContacts, updateContact } from "@lapisui/contacts/full";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("before " + JSON.stringify({ perm: await getPermission(), listDenied: await code(() => listContacts()) }));
  logLine("awaiting_grant");
  for (let i = 0; i < 60; i++) {
    if ((await getPermission()) === "granted") break;
    await new Promise<void>(r => setTimeout(r, 250));
  }

  // 1. Create -> List -> Update -> Delete against real ContactsProvider
  const created = await createContact({ displayName: "Ada Lovelace", phones: ["+15550101"], emails: ["ada@lith.dev"] });
  logLine("created " + JSON.stringify(created));

  const listed = await listContacts();
  const found = listed.find(c => c.id === created.id);
  logLine("listed " + JSON.stringify(found ?? null));

  await updateContact(created.id, { displayName: "Ada Byron", phones: ["+15550202"], emails: ["byron@lith.dev"] });
  const afterUpdate = (await listContacts()).find(c => c.id === created.id);
  logLine("updated " + JSON.stringify(afterUpdate ?? null));

  await deleteContact(created.id);
  const afterDelete = (await listContacts()).find(c => c.id === created.id);
  logLine("deleted " + JSON.stringify({ gone: afterDelete === undefined }));

  // 2. Zero-permission picker launch (cancelled by test harness via KEYCODE_BACK)
  logLine("launching_pick");
  const picked = await pickContact();
  logLine("picked " + JSON.stringify(picked));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
