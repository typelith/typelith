import { getSigningKey, deleteSigningKey, PlatformError } from "@lapisui/keychain/signing";
import { LapisSigning } from "../../src/gen/android-signing.gen.js";
import { accountFile, java } from "../../src/host/android-map.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";
import { concurrent, remove, roundTrip } from "../signing.js";

async function main(): Promise<void> {
  const id = "ssh";
  if (!await getSigningKey(id)) {
    logLine("created " + await concurrent(id));
    return;
  }
  logLine("reopened " + await roundTrip(id, false));
  // Keep a real provider reference live while deleting the alias.
  const held = LapisSigning.open(accountFile(id), false)!;
  try {
    await deleteSigningKey(id);
    try { java(() => held.signature(Uint8Array.of(1))); }
    catch (e) { if (e instanceof PlatformError) logLine("stale " + e.code); else throw e; }
  } finally { void held.close(); }
  logLine("deleted " + await remove(id));
}
main().catch((e: unknown) => logLine("error " + String(e)));
