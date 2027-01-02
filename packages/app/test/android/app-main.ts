// The e2e program of test/android.test.mjs for @lapisui/app: reports through android.util.Log (tag LithE2E). The test changes the locale /
// time zone / time format of the device while the program runs (it logs "watching", then every watchLocale() snapshot).
import { autostart, dirs, info, locale, openSettings, openUrl, setBadge, watchLocale } from "@lapisui/app";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("info " + JSON.stringify({ info: await info(), dirs: await dirs() }));
  logLine("locale " + JSON.stringify(await locale()));
  logLine("misc " + JSON.stringify({
    badge: await code(() => setBadge(3)),
    autostartGet: await code(() => autostart.get()),
    autostartSet: await code(() => autostart.set(true)),
    scheme: await code(() => openUrl("file:///etc/hosts")),
    intent: await code(() => openUrl(" \tInTent://x/#Intent;end")),
    garbage: await code(() => openUrl("nope")),
    noHandler: await openUrl("mailto:e2e@example.com"),
    settings: await code(() => openSettings()),
  }));
  const feed = watchLocale();
  logLine("watching");
  for await (const l of feed) logLine("watch " + JSON.stringify(l));
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
