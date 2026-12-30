import type { Feed, Lease } from "@lapisui/capability-types";

export type LocationPermission = {
  accuracy: "full" | "reduced";
} & ({ state: "prompt" | "denied" | "restricted"; scope: "none" }
  | { state: "granted"; scope: "foreground" | "background" });
export interface GeoPosition {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  epochMs: number;
}
export interface LocationOptions {
  /** Off unless asked for, on every platform: it costs power. */
  highAccuracy?: boolean;
  timeoutMs?: number;
}
export declare function getPermission(): Promise<LocationPermission>;
export declare function requestForeground(): Promise<LocationPermission>;
export declare function current(options?: LocationOptions): Promise<GeoPosition>;
export declare function watch(options?: LocationOptions): Promise<Feed<GeoPosition>>;

// Check the live foreground grant again before the separate Android background prompt.
// Web and Linux have no persistent location or geofence service (UNSUPPORTED_OS). watchBackground is NOT_IMPLEMENTED on Android.
export type Granted = Extract<LocationPermission, { state: "granted" }>;
export interface Fence { id: string; latitude: number; longitude: number; radiusMeters: number }
export interface Crossing {
  deliveryId: string;
  fenceId: string;
  transition: "enter" | "exit";
  epochMs: number;
  ack(): Promise<void>;
}
export declare function requestBackground(grant: Granted): Promise<LocationPermission>;
export declare function watchBackground(options?: LocationOptions): Promise<Feed<GeoPosition>>;
/** One fence per id: monitoring an id again, also after the process was restarted, replaces it, and the lease it was under no longer ends it. */
export declare function monitor(fences: readonly Fence[]): Promise<Lease>;
export declare function crossings(): Promise<Feed<Crossing>>;
