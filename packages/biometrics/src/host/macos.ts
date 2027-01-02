// macOS: LAContext through `lith bindgen objc --ffi` (../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// status() only asks whether the policy could be evaluated and never shows anything; authenticate() shows the system's dialog.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import * as LA from "../gen/macos.gen.js";

const LA_DOMAIN = "com.apple.LocalAuthentication";

/** The LAError code (-1 … -10) of a LocalAuthentication NSError. */
function laCode(error: unknown): number | undefined {
  return error instanceof objc.ObjcError && error.domain === LA_DOMAIN ? error.code : undefined;
}

function statusOf(c: LA.LAContext, policy: bigint): Contract.BiometricStatus {
  try {
    return c.canEvaluatePolicyError(policy) ? "available" : "unavailable";
  } catch (error) {
    switch (laCode(error)) {
      case -7: return "not-enrolled";
      case -8: return "locked-out";
      case undefined: throw objcError(error);
      default: return "unavailable";
    }
  }
}

export async function status(): Promise<Contract.BiometricStatus> {
  using c = LA.LAContext.init();
  return statusOf(c, LA.LAPolicyDeviceOwnerAuthenticationWithBiometrics);
}
status satisfies typeof Contract.status;

export async function authenticate(options: Contract.Challenge): Promise<Contract.BiometricOutcome> {
  // an empty reason raises an Objective-C exception, which ends the process
  if (options.reason === "") throw new PlatformError("UNSUPPORTED_OPTION", "a reason is required");
  const policy = options.policy === "biometric-or-credential" ? LA.LAPolicyDeviceOwnerAuthentication
    : options.policy === "biometric-or-companion" ? LA.LAPolicyDeviceOwnerAuthenticationWithBiometricsOrCompanion
    : LA.LAPolicyDeviceOwnerAuthenticationWithBiometrics;
  using c = LA.LAContext.init();
  const now = statusOf(c, policy);
  if (now === "locked-out") return "locked-out";
  if (now !== "available") throw new PlatformError("HARDWARE_UNAVAILABLE", now);
  if (options.cancelLabel !== undefined && options.cancelLabel !== "") c.localizedCancelTitle = options.cancelLabel;
  try {
    const ok = await new Promise<boolean>((resolve, reject) => {
      c.evaluatePolicyLocalizedReasonReply(policy, options.reason, (success, error) => {
        if (error !== null) reject(error);
        else resolve(success);
      });
    });
    return ok ? "authenticated" : "failed";
  } catch (error) {
    switch (laCode(error)) {
      case -1: return "failed";
      case -2: case -3: case -4: case -9: return "cancelled";
      case -8: return "locked-out";
      default: throw objcError(error);
    }
  }
}
authenticate satisfies typeof Contract.authenticate;
