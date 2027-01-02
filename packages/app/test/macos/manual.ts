// Run by hand in a disposable app bundle, check the Dock, Finder and sheets, then send the declared URL and document and close the window.
import { Window, View } from "@lapisui/core";
import { autostart, launches, openUrl, revealFile, setBadge, watchLocale } from "@lapisui/app";
import { alert, confirm } from "@lapisui/app/dialog";
import { requestReview } from "@lapisui/app/review";
import { execPath } from "lith:process";

const window = Window.open(() => View({}), { width: 480, height: 300 });
await window.opened;
const changes = watchLocale();
const incoming = launches();
async function showLaunches(): Promise<void> {
  for await (const launch of incoming) {
    if (launch.urls.length > 0) console.log("urls", launch.urls.join(", "));
    if (launch.files.length > 0) {
      console.log("files", launch.files.map(file => file.name).join(", "));
      for (const file of launch.files) await file.close();
    }
  }
}
async function observe(): Promise<void> {
  for await (const locale of changes) console.log(JSON.stringify(locale));
}
const observing = Promise.all([observe(), showLaunches()]);
try {
  await setBadge(42);
  try {
    if (!await confirm("Does the Dock badge show 42?")) throw new Error("missing badge");
  } finally { await setBadge(null); }
  await alert("Check that the badge cleared and this message is a sheet.");
  await revealFile(execPath);
  if (await confirm("Open the example web page?")) console.log("browser", await openUrl("https://example.org/"));
  if (!await autostart.get() && await confirm("Register this test bundle at login, then unregister it?")) {
    try { await autostart.set(true); console.log("registered", await autostart.get()); }
    finally { await autostart.set(false); console.log("unregistered", await autostart.get()); }
  }
  if (await confirm("Request a review from the App Store?")) await requestReview();
  await window.closed;
} finally {
  await Promise.all([changes.close(), incoming.close()]);
  await observing;
  window.close();
}
