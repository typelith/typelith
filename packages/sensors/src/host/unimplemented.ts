import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const openAccelerometer: typeof Contract.openAccelerometer = reject;
export const openGyroscope: typeof Contract.openGyroscope = reject;
export const openAttitude: typeof Contract.openAttitude = reject;
export const orientations: typeof Contract.orientations = fail;
export const pedometerSteps: typeof Contract.pedometerSteps = fail;
