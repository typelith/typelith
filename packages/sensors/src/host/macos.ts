// macOS has no motion sensor or step counter API (Core Motion's managers are not available there). Display rotation exists
// and is not read yet.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

async function none(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
async function missing(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const openAccelerometer: typeof Contract.openAccelerometer = none;
export const openGyroscope: typeof Contract.openGyroscope = none;
export const openAttitude: typeof Contract.openAttitude = none;
export const watchOrientation: typeof Contract.watchOrientation = opts => latest<Contract.Orientation>(missing, opts?.signal);
export const watchSteps: typeof Contract.watchSteps = opts => latest<Contract.StepReading>(none, opts?.signal);
