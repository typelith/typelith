// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// verifies webauthn.dll API version & platform authenticator probe + typed option errors.
// Live authenticator ceremony (MakeCredential / GetAssertion) is NOT-RUN without a hardware authenticator.
import { authenticatePasskey, createPasskey, isPasskeySupported, PlatformError } from "@lapisui/passkeys";

const supported = await isPasskeySupported();
console.log("supported " + String(supported));
try {
  await createPasskey({
    challenge: new Uint8Array([1, 2, 3]),
    rp: { name: "MissingRpId" },
    user: { id: new Uint8Array([1]), name: "u", displayName: "U" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  });
} catch (e) {
  console.log("create-missing-rpid " + (e instanceof PlatformError ? e.code : String(e)));
}
try {
  await authenticatePasskey({ challenge: new Uint8Array([1, 2, 3]) });
} catch (e) {
  console.log("auth-missing-rpid " + (e instanceof PlatformError ? e.code : String(e)));
}
