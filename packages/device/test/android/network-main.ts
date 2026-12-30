// The e2e program of test/android.test.mjs for @lapisui/device/network: one networkStatus(), then every watchNetwork() snapshot
// (the first is the current state) until the test stops the app. Reports through android.util.Log (tag LithE2E).
import { networkStatus, watchDefaultNetwork, watchNetwork } from "@lapisui/device/network";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  logLine("net " + JSON.stringify(await networkStatus()));
  void names().catch(failed);
  for await (const s of watchNetwork()) logLine("watch " + JSON.stringify(s));
}
async function names(): Promise<void> {
  for await (const name of watchDefaultNetwork()) logLine("default " + String(name));
}
const failed = (e: unknown): void => { logLine("error " + String(e)); };
main().catch(failed);
