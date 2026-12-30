// E2E program for @lapisui/passkeys on Android (CredentialManager probe + typed error when Play services absent).
import { authenticatePasskey, createPasskey, isPasskeySupported } from "@lapisui/passkeys";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const supported = await isPasskeySupported();
  const createCode = await code(() => createPasskey({
    challenge: new Uint8Array([1, 2, 3, 4]),
    rp: { id: "example.com", name: "Example" },
    user: { id: new Uint8Array([9, 8]), name: "ada", displayName: "Ada" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  }));
  const authCode = await code(() => authenticatePasskey({
    challenge: new Uint8Array([5, 6, 7, 8]),
    rpId: "example.com",
  }));
  logLine("result " + JSON.stringify({ supported, createCode, authCode }));
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
