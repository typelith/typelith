// macOS: LAContext through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh) and @typelith/bindgen-darwin.
// status() only asks whether the policy could be evaluated and never shows anything; authenticate() shows the system's
// dialog. The framework's NSError crosses as INTERNAL with its description, which carries the LAError code.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as LA from "../gen/macos.gen.js";

let installed = false;
function context(): LA.LAContext {
  if (!installed) { LA.installTransport(swiftTransport("LocalAuthentication")); installed = true; }
  return LA.LAContext.init();
}

/** The LAError code (-1 … -10) in the description of the NSError a call failed with. */
function laCode(error: unknown): number | undefined {
  const found = /Domain=com\.apple\.LocalAuthentication Code=(-?\d+)/.exec((error as Error).message);
  return found === null ? undefined : Number(found[1]);
}

function statusOf(c: LA.LAContext, policy: LA.LAPolicy): Contract.BiometricStatus {
  try {
    return c.canEvaluatePolicy(policy) ? "available" : "unavailable";
  } catch (error) {
    switch (laCode(error)) {
      case -7: return "not-enrolled";
      case -8: return "locked-out";
      case undefined: throw error;
      default: return "unavailable";
    }
  }
}

export async function status(): Promise<Contract.BiometricStatus> {
  await using c = context();
  return statusOf(c, { kind: "deviceOwnerAuthenticationWithBiometrics" });
}
status satisfies typeof Contract.status;

export async function authenticate(options: Contract.Challenge): Promise<Contract.BiometricOutcome> {
  // an empty reason raises an Objective-C exception, which ends the process
  if (options.reason === "") throw new PlatformError("UNSUPPORTED_OPTION", "a reason is required");
  const policy: LA.LAPolicy = { kind: options.policy === "biometric-or-credential" ? "deviceOwnerAuthentication"
    : options.policy === "biometric-or-companion" ? "deviceOwnerAuthenticationWithBiometricsOrCompanion"
    : "deviceOwnerAuthenticationWithBiometrics" };
  await using c = context();
  const now = statusOf(c, policy);
  if (now === "locked-out") return "locked-out";
  if (now !== "available") throw new PlatformError("HARDWARE_UNAVAILABLE", now);
  if (options.cancelLabel !== undefined && options.cancelLabel !== "") c.setLocalizedCancelTitle(options.cancelLabel);
  try {
    return await c.evaluatePolicy(policy, options.reason) ? "authenticated" : "failed";
  } catch (error) {
    switch (laCode(error)) {
      case -1: return "failed";
      case -2: case -3: case -4: case -9: return "cancelled";
      case -8: return "locked-out";
      default: throw error;
    }
  }
}
authenticate satisfies typeof Contract.authenticate;
