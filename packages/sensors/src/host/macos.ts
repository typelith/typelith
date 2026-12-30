// macOS has no motion sensor or step counter API (Core Motion's managers are not available there). Display rotation exists
// and is not read yet.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function none(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }

export const openAccelerometer: typeof Contract.openAccelerometer = none;
export const openGyroscope: typeof Contract.openGyroscope = none;
export const openAttitude: typeof Contract.openAttitude = none;
export const orientations: typeof Contract.orientations = () => { throw new PlatformError("NOT_IMPLEMENTED"); };
export const pedometerSteps: typeof Contract.pedometerSteps = () => { throw new PlatformError("UNSUPPORTED_OS"); };
