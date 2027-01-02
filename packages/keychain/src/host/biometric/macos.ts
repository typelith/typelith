import { authenticate } from "@lapisui/biometrics";
import { PlatformError } from "@lapisui/capability-types";
import { passwords } from "../macos.js";
import { verified } from "../macos-map.js";

// This prompt gates the package's operations. The item's ACL is still the keychain's ordinary ACL.
async function verify(): Promise<void> {
  try { verified(await authenticate({ reason: "Access a saved credential", policy: "biometric-only" })); }
  catch (error) {
    if (error instanceof PlatformError) {
      throw error.code === "LOCKED" ? new PlatformError("PERMISSION_DENIED", error.cause) : error;
    }
    throw new PlatformError("INTERNAL", error);
  }
}

export function biometric(keychain?: bigint) { return passwords(keychain, verify); }

export const { getBytes, getPassword, setBytes, setPassword, remove } = biometric();
