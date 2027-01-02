import type { Feed, Lease, Permission } from "@lapisui/capability-types";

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
export declare const permission: Permission<LocationPermission>;
export declare function current(options?: LocationOptions): Promise<GeoPosition>;
export declare function watch(options?: LocationOptions & { signal?: AbortSignal }): Feed<GeoPosition>;

// /background: exports its own `permission` (request() checks live foreground grant first, rejecting with PERMISSION_DENIED
// when absent) and `watch`, plus `monitor` and `crossings`. Web and Linux have no persistent location or geofence service
// (UNSUPPORTED_OS). `watch` on /background is NOT_IMPLEMENTED on Android.
export interface Fence { id: string; latitude: number; longitude: number; radiusMeters: number }
export interface Crossing {
  deliveryId: string;
  fenceId: string;
  transition: "enter" | "exit";
  epochMs: number;
  finish(): Promise<void>;
}
/** One fence per id: monitoring an id again, also after the process was restarted, replaces it, and the lease it was under no longer ends it. */
export declare function monitor(fences: readonly Fence[]): Promise<Lease>;
export declare function crossings(options?: { signal?: AbortSignal }): Feed<Crossing>;
