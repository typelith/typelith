import { getKey, removeKey, PlatformError } from "@lapisui/keychain/signing";
import { openSigningHandle } from "../../src/host/signing/android.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";
import { concurrent, remove, roundTrip } from "../signing.js";

async function main(): Promise<void> {
  const id = "ssh";
  if (!await getKey(id)) {
    logLine("created " + await concurrent(id));
    return;
  }
  logLine("reopened " + await roundTrip(id, false));
  // Keep a real provider reference live while deleting the alias.
  using held = (await openSigningHandle(id, false))!;
  await removeKey(id);
  try { held.signature(Uint8Array.of(1)); }
  catch (e) { if (e instanceof PlatformError) logLine("stale " + e.code); else throw e; }
  logLine("deleted " + await remove(id));
}
main().catch((e: unknown) => logLine("error " + String(e)));
