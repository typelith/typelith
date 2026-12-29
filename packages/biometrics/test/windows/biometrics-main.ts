// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// probes Windows Hello availability via WinRT UserConsentVerifier and checks typed errors.
import { authenticate, status, PlatformError } from "@lapisui/biometrics";

const st = await status();
console.log("status " + st);
try {
  await authenticate({ reason: "test", policy: "biometric-or-companion" });
} catch (e) {
  console.log("companion-err " + (e instanceof PlatformError ? e.code : String(e)));
}
if (st !== "available") {
  try {
    await authenticate({ reason: "biometric probe" });
  } catch (e) {
    console.log("auth-unavail " + (e instanceof PlatformError ? e.code : String(e)));
  }
}
