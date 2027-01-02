import type { Feed, Lease } from "@lapisui/capability-types";

// Implemented on Android and the Web; Linux has orientation only. iOS and Windows reject with NOT_IMPLEMENTED. macOS has no motion
// sensor or step counter API (UNSUPPORTED_OS); its watchOrientation is NOT_IMPLEMENTED. Browsers have no step counter (UNSUPPORTED_OS).
// Right handed device axes: right, top, out of screen. Linux sensor-proxy
// supports only orientation: raw IMU opens and watchSteps are NOT_IMPLEMENTED there.
export interface SensorOptions { hz?: number }
export interface VectorSample { timestampNs: bigint; x: number; y: number; z: number }
export interface AttitudeSample extends VectorSample { w: number }
export interface HighFreqSensor<T> extends Lease {
  /** Copies the latest sample into `out`. False until a sample is available. */
  readLatest(out: T): boolean;
}
export type Orientation = "portrait-primary" | "portrait-secondary" | "landscape-primary" | "landscape-secondary";
export interface StepReading { steps: number; basis: "since-boot" }

/** Specific force in m/s², face up at rest gives +9.80665 on z. */
export declare function openAccelerometer(options?: SensorOptions): Promise<HighFreqSensor<VectorSample>>;
/** Angular velocity in rad/s. */
export declare function openGyroscope(options?: SensorOptions): Promise<HighFreqSensor<VectorSample>>;
/** Relative orientation quaternion, arbitrary yaw. */
export declare function openAttitude(options?: SensorOptions): Promise<HighFreqSensor<AttitudeSample>>;
/** Single reader, latest orientation only. */
export declare function watchOrientation(opts?: { signal?: AbortSignal }): Feed<Orientation>;
/** Independent MOTION / ACTIVITY_RECOGNITION permission, never requested by IMU opens. */
export declare function watchSteps(opts?: { signal?: AbortSignal }): Feed<StepReading>;
