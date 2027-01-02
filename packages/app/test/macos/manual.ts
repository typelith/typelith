// Run by hand in a disposable app bundle, check the Dock, Finder and sheets, then send the declared URL and document and close the window.
import { Window, View } from "@lapisui/core";
import { autostartStatus, deepLinks, openItems, openUrl, revealFile, setAutostart, setBadge } from "@lapisui/app";
import { alert, confirm } from "@lapisui/app/dialog";
import { requestReview } from "@lapisui/app/review";
import { watchLocale } from "@lapisui/app/locale";
import { execPath } from "lith:process";

const window = Window.open(() => View({}), { width: 480, height: 300 });
await window.opened;
const changes = watchLocale();
const links = deepLinks({ consumer: "manual" });
const items = openItems({ consumer: "manual" });
async function showLinks(): Promise<void> {
  for await (const link of links) { console.log("link", link.url); await link.ack(); }
}
async function showFiles(): Promise<void> {
  for await (const group of items) {
    console.log("files", group.selection.files.map(file => file.name).join(", "));
    await group.selection.close();
    await group.ack();
  }
}
async function observe(): Promise<void> {
  for await (const locale of changes) console.log(JSON.stringify(locale));
}
const observing = Promise.all([observe(), showLinks(), showFiles()]);
try {
  await setBadge(42);
  try {
    if (!await confirm("Does the Dock badge show 42?")) throw new Error("missing badge");
  } finally { await setBadge(null); }
  await alert("Check that the badge cleared and this message is a sheet.");
  await revealFile(execPath);
  if (await confirm("Open the example web page?")) console.log("browser", await openUrl("https://example.org/"));
  if (await autostartStatus() === "disabled" && await confirm("Register this test bundle at login, then unregister it?")) {
    try { console.log("registered", await setAutostart(true)); }
    finally { console.log("unregistered", await setAutostart(false)); }
  }
  if (await confirm("Request a review from the App Store?")) await requestReview();
  await window.closed;
} finally {
  await Promise.all([changes.close(), links.close(), items.close()]);
  await observing;
  window.close();
}
