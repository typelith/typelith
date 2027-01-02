import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
function feed<T>(opts?: { signal?: AbortSignal }): Feed<T> { return latest<T>(reject, opts?.signal); }

export const openAccelerometer: typeof Contract.openAccelerometer = reject;
export const openGyroscope: typeof Contract.openGyroscope = reject;
export const openAttitude: typeof Contract.openAttitude = reject;
export const watchOrientation: typeof Contract.watchOrientation = feed;
export const watchSteps: typeof Contract.watchSteps = feed;
