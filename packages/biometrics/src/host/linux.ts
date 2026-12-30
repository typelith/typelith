// Linux: fingerprint verification through fprintd (net.reactivated.Fprint on the system bus). The proxies come
// from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/net.reactivated.Fprint.xml) and run through @typelith/bindgen-dbus.
// Without fprintd, a fingerprint device or enrolled prints the status is unavailable / not-enrolled and no prompt is
// ever shown; authenticate then fails with HARDWARE_UNAVAILABLE. The policy cannot fall back to a password or a companion
// device: fprintd only verifies fingers, so every policy is a fingerprint verification and a miss is "failed".
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Device, Manager } from "../gen/linux.gen.js";
import { SYSTEM, busError } from "./linux-dbus.js";
import { errorName, outcomeOf, statusOfError } from "./linux-map.js";

const FPRINT = "net.reactivated.Fprint";
const MANAGER_PATH = "/net/reactivated/Fprint/Manager";
const VERIFY_MS = 60000;

/** The default fingerprint device, or the failure of asking for it. */
async function defaultDevice(): Promise<Device> {
  const path = await Manager.proxy(SYSTEM, FPRINT, MANAGER_PATH).getDefaultDevice();
  return Device.proxy(SYSTEM, FPRINT, path);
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
    const name = errorName(error);
    if (name === "net.reactivated.Fprint.Error.AlreadyInUse") throw new PlatformError("HARDWARE_UNAVAILABLE", error);
    if (name === "net.reactivated.Fprint.Error.PermissionDenied") throw new PlatformError("PERMISSION_DENIED", error);
    throw busError(error);
  }
  const { promise: final, resolve } = Promise.withResolvers<Contract.BiometricOutcome | "error">();
  let match: { close(): Promise<void> } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  try {
    match = await device.onVerifyStatus((result: string, done: boolean) => {
      const outcome = outcomeOf(result, done);
      if (outcome !== undefined) resolve(outcome);
    });
    await device.verifyStart("any");
    started = true;
    timer = setTimeout(() => resolve("cancelled"), VERIFY_MS);
    const outcome = await final;
    if (outcome === "error") throw new PlatformError("INTERNAL", "fprintd reported an error while verifying");
    return outcome;
  } catch (error) {
    throw busError(error);
  } finally {
    clearTimeout(timer);
    await match?.close().catch(() => {});
    if (started) await device.verifyStop().catch(() => {});
    await device.release().catch(() => {});
  }
}
authenticate satisfies typeof Contract.authenticate;
