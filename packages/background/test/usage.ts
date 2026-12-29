import { schedule, type TaskEntry } from "../src/index.ts";
import { pickContact } from "../../contacts/src/index.ts";
import { presentAddEventDialog } from "../../calendar/src/index.ts";
import { saveToLibrary } from "../../media-library/src/index.ts";
import { openAsset } from "../../media-library/src/manage.ts";
import { recognize } from "../../speech/src/recognize.ts";

export const task: TaskEntry = async ({ signal }) => {
  signal.throwIfAborted();
};

export async function checkContracts() {
  await schedule("example.sync", { everyMs: 900_000, network: "any", charging: true });
  await schedule("example.photos", { newMedia: true, earliestStartMs: 60_000, network: "unmetered" });
  // @ts-expect-error Only any and unmetered are supported.
  await schedule("example.sync", { network: "wifi" });
  const contact = await pickContact();
  // @ts-expect-error The general picker does not grant access to phone numbers.
  contact?.phones;
  const result: "saved" | "cancelled" | "handed-off" =
    await presentAddEventDialog({ title: "Lunch", startMs: 0, endMs: 3600000 });

  await using asset = await openAsset("photo");
  await saveToLibrary(asset, { album: "Copies" });
  // @ts-expect-error Native handles need asynchronous disposal.
  using invalid = asset;
  // @ts-expect-error The caller must explicitly choose whether cloud processing is allowed.
  await recognize({ language: "en" });
  await using feed = await recognize({ language: "en", onDeviceOnly: true });
  for await (const transcript of feed) if (transcript.final) return transcript.text;
  return result;
}
