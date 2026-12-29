// Built for Windows by ../windows-biometric.test.mjs and run in the VM's console session:
// verifies @lapisui/keychain/biometric checks Windows Hello (UserConsentVerifier + KeyCredentialManager)
// and returns typed errors (PERMISSION_DENIED for interaction:"deny", HARDWARE_UNAVAILABLE without Hello hardware).
import { getPassword, setPassword, PlatformError } from "@lapisui/keychain/biometric";

try {
  await getPassword("alice", { interaction: "deny" });
} catch (e) {
  console.log("deny " + (e instanceof PlatformError ? e.code : String(e)));
}
try {
  await setPassword("alice", "secret", { service: "lith-bio-test" });
  console.log("set ok");
} catch (e) {
  console.log("set-err " + (e instanceof PlatformError ? e.code : String(e)));
}
