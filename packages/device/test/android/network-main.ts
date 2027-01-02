// The e2e program of test/android.test.mjs for @lapisui/device/network: one status(), then every watch() snapshot
// (the first is the current state) until the test stops the app. Reports through android.util.Log (tag LithE2E).
import { status, watch, watchDefault } from "@lapisui/device/network";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  logLine("net " + JSON.stringify(await status()));
  void names().catch(failed);
  for await (const s of watch()) logLine("watch " + JSON.stringify(s));
}
async function names(): Promise<void> {
  for await (const name of watchDefault()) logLine("default " + String(name));
}
const failed = (e: unknown): void => { logLine("error " + String(e)); };
main().catch(failed);
