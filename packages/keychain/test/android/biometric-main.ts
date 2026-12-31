// E2E program for @lapisui/keychain/biometric: hardware AndroidKeyStore key bound to BiometricPrompt.CryptoObject(cipher).
import { deleteItem, getPassword, setPassword } from "@lapisui/keychain/biometric";
import { KeyStore } from "../../src/gen/android.gen.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { return await f(); } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

/** The key by the name that installed applications have it under: the service is the application, in hex. */
function hasKey(): boolean {
  const ks = KeyStore.getInstance("AndroidKeyStore")!;
  ks.load(undefined, undefined);
  return ks.containsAlias("lith.keychain.bio.v1.a." + [...new TextEncoder().encode("dev.typelith.e2ekeychain.bio")].map(b => b.toString(16)).join(""));
}

async function main(): Promise<void> {
  // Missing item returns null without prompting
  logLine("initial " + JSON.stringify({
    missing: await getPassword("bio-acct"),
    denySet: await code(() => setPassword("bio-acct", "s", { interaction: "deny" })),
    key: hasKey(),
  }));

  // 1. Store secret (triggers BiometricPrompt with CryptoObject(encryptCipher); test touches finger 1)
  logLine("set_start");
  await setPassword("bio-acct", "bio-secret-✓");
  logLine("set_done");

  // 2. Deny interaction on existing item throws PERMISSION_DENIED without prompting
  logLine("deny_get " + JSON.stringify(await code(() => getPassword("bio-acct", { interaction: "deny" }))));

  // 3. Cancel decrypt prompt -> USER_CANCELLED
  logLine("cancel_get_start");
  const cancelled = await code(() => getPassword("bio-acct"));
  logLine("cancel_get " + JSON.stringify(cancelled));

  // 4. Authenticate decrypt prompt (finger touch 1) -> returns exact plaintext decrypted by unlocked CryptoObject(cipher)
  logLine("get_start");
  const secret = await getPassword("bio-acct");
  logLine("got " + JSON.stringify(secret));

  // 5. Delete removes item
  await deleteItem("bio-acct");
  logLine("after_delete " + JSON.stringify({ item: await getPassword("bio-acct"), key: hasKey() }));
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
