// The e2e program of test/android.test.mjs for @lapisui/browser: opens URLs and reports each outcome through android.util.Log (tag LithE2E).
import { open } from "@lapisui/browser";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { return await f(); } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("refused " + JSON.stringify({
    scheme: await code(() => open("javascript:alert(1)", { fallback: "external" })),
    garbage: await code(() => open("not a url", { fallback: "external" })),
    noFallback: await code(() => open("https://example.com/lith-e2e-no-fallback")),
    color: await code(() => open("https://example.com/", { toolbarColor: "red", fallback: "external" })),
  }));
  logLine("opened " + JSON.stringify(await code(() => open("https://example.com/lith-e2e?x=1&y=ä", { toolbarColor: "#336699", fallback: "external" }))));
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
