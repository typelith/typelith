// E2E program for @lapisui/calendar (0-perm ACTION_INSERT handoff) and /full (CalendarContract CRUD).
import { addEvent } from "@lapisui/calendar";
import { create, remove, permission, list, update } from "@lapisui/calendar/full";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("before " + JSON.stringify({ perm: await permission.get(), listDenied: await code(() => list(0, 1000)) }));
  logLine("awaiting_grant");
  for (let i = 0; i < 60; i++) {
    if ((await permission.get()) === "granted") break;
    await new Promise<void>(r => setTimeout(r, 250));
  }

  const startMs = 1800000000000;
  const endMs = startMs + 3600000;
  const created = await create({ title: "Lith Launch Review", startMs, endMs, location: "Room 42" });
  logLine("created " + JSON.stringify(created));

  const listed = await list(startMs - 1000, endMs + 1000);
  const found = listed.find(e => e.id === created.id);
  logLine("listed " + JSON.stringify(found ?? null));

  await update(created.id, { title: "Lith Launch Shipped", startMs, endMs: endMs + 1800000, location: "Auditorium" });
  const afterUpdate = (await list(startMs - 1000, endMs + 3600000)).find(e => e.id === created.id);
  logLine("updated " + JSON.stringify(afterUpdate ?? null));

  // A weekly event the harness put into the calendar, seen three weeks after its first occurrence
  const week = 7 * 86400000;
  const weekly = (await list(startMs + 3 * week - 1000, startMs + 4 * week + 1000)).filter(e => e.title === "Lith Weekly");
  logLine("weekly " + JSON.stringify({ starts: weekly.map(e => (e.startMs - startMs) / week), lengths: weekly.map(e => e.endMs - e.startMs),
    update: await code(() => update(weekly[0]?.id ?? "0", { title: "moved", startMs, endMs })) }));

  await new Promise<void>(r => setTimeout(r, 3000)); // the harness asks the provider which calendar holds the event
  await remove(created.id);
  const afterDelete = (await list(startMs - 1000, endMs + 3600000)).find(e => e.id === created.id);
  logLine("deleted " + JSON.stringify({ gone: afterDelete === undefined }));

  const dialog = await addEvent({ title: "Draft Event", startMs, endMs, location: "HQ" });
  logLine("dialog " + JSON.stringify(dialog));
  // Keep Activity alive briefly so startActivity(ACTION_INSERT) completes before finishAndRemoveTask()
  await new Promise<void>(r => setTimeout(r, 2000));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
