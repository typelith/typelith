// Linux: fingerprint verification through fprintd (net.reactivated.Fprint on the system bus). The proxies come
// from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/net.reactivated.Fprint.xml).
// Without fprintd, a fingerprint device or enrolled prints the status is unavailable / not-enrolled and no prompt is
// ever shown; authenticate then fails with HARDWARE_UNAVAILABLE. The policy cannot fall back to a password or a companion
// device: fprintd only verifies fingers, so every policy is a fingerprint verification and a miss is "failed".
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { systemBus } from "@typelith/bindgen-dbus/bus";
import { busError } from "@typelith/bindgen-dbus/errors";
import { Device, Manager } from "../gen/linux.gen.js";
import { outcomeOf, statusOfError } from "./linux-map.js";

const FPRINT = "net.reactivated.Fprint";
const MANAGER_PATH = "/net/reactivated/Fprint/Manager";
const VERIFY_MS = 60000;
const CLAIM_ERRORS = {
  "net.reactivated.Fprint.Error.AlreadyInUse": "HARDWARE_UNAVAILABLE",
  "net.reactivated.Fprint.Error.PermissionDenied": "PERMISSION_DENIED",
} as const;

/** The default fingerprint device, or the failure of asking for it. */
async function defaultDevice(): Promise<Device> {
  const bus = await systemBus();
  const path = await new Manager(bus, FPRINT, MANAGER_PATH).getDefaultDevice();
  return new Device(bus, FPRINT, path);
}

export async function status(): Promise<Contract.BiometricStatus> {
  try {
    // "" is the calling user
    const fingers = await (await defaultDevice()).listEnrolledFingers("");
    return fingers.length > 0 ? "available" : "not-enrolled";
  } catch (error) {
    return statusOfError(error);
  }
}
status satisfies typeof Contract.status;

export async function authenticate(_options: Contract.Challenge): Promise<Contract.BiometricOutcome> {
  const now = await status();
  if (now !== "available") throw new PlatformError("HARDWARE_UNAVAILABLE", now);
  let device: Device;
  try {
    device = await defaultDevice();
    await device.claim("");
  } catch (error) {
    throw busError(error, CLAIM_ERRORS);
  }
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let timedOut = false;
  try {
    using statuses = device.onVerifyStatus({ signal: stop.signal });
    await device.verifyStart("any");
    started = true;
    timer = setTimeout(() => { timedOut = true; stop.abort(); }, VERIFY_MS);
    for await (const [result, done] of statuses) {
      const outcome = outcomeOf(result, done);
      if (outcome !== undefined) {
        if (outcome === "error") throw new PlatformError("INTERNAL", "fprintd reported an error while verifying");
        return outcome;
      }
    }
    if (timedOut) return "cancelled";
    throw new PlatformError("INTERNAL", "fprintd verify stream ended");
  } catch (error) {
    throw busError(error);
  } finally {
    clearTimeout(timer);
    stop.abort();
    if (started) await device.verifyStop().catch(() => {});
    await device.release().catch(() => {});
  }
}
authenticate satisfies typeof Contract.authenticate;
