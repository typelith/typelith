// Built by ../linux.test.mjs with `lith build` for Linux: no passkey API there, a typed UNSUPPORTED_OS.
import { PlatformError, authenticatePasskey, createPasskey, isPasskeySupported } from "@lapisui/passkeys";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    return String(await work());
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

const challenge = new Uint8Array([1, 2, 3]);
console.log("supported", await isPasskeySupported());
console.log("create", await code(() => createPasskey({
  challenge, rp: { name: "x" }, user: { id: challenge, name: "u", displayName: "U" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }],
})));
console.log("authenticate", await code(() => authenticatePasskey({ challenge })));
