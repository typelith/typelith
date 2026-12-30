// E2E program for @lapisui/biometrics on Android: status() + authenticate() (finger touch -> authenticated, negative button -> cancelled).
import { authenticate, status } from "@lapisui/biometrics";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  logLine("status " + JSON.stringify(await status()));
  logLine("auth1_start");
  const r1 = await authenticate({ reason: "Lith Biometric E2E", cancelLabel: "Abort" });
  logLine("auth1 " + JSON.stringify(r1));

  logLine("auth2_start");
  const r2 = await authenticate({ reason: "Lith Cancel E2E", cancelLabel: "Abort" });
  logLine("auth2 " + JSON.stringify(r2));

  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
