import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { SensorOptions, VectorSample, AttitudeSample, HighFreqSensor, StepReading, Orientation } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const openAccelerometer: typeof Contract.openAccelerometer = host.openAccelerometer;
export const openGyroscope: typeof Contract.openGyroscope = host.openGyroscope;
export const openAttitude: typeof Contract.openAttitude = host.openAttitude;
export const watchOrientation: typeof Contract.watchOrientation = host.watchOrientation;
export const watchSteps: typeof Contract.watchSteps = host.watchSteps;
