import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError, type Feed } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";

function geo() {
  return globalThis.navigator?.geolocation ?? unsupported();
}

async function getPermission(): Promise<Contract.LocationPermission> {
  geo();
  if (!navigator.permissions?.query) unsupported();
  try {
    const { state } = await navigator.permissions.query({ name: "geolocation" });
    // The UA does not disclose precise authorization. Never promise full accuracy.
    return state === "granted" ? { state, scope: "foreground", accuracy: "reduced" }
      : { state, scope: "none", accuracy: "reduced" };
  } catch (error) { throw webError(error); }
}

async function requestPermission(): Promise<Contract.LocationPermission> {
  try {
    await current({ timeoutMs: 30000 });
    return { state: "granted", scope: "foreground", accuracy: "reduced" };
  } catch (error) {
    if (error instanceof PlatformError && error.code === "PERMISSION_DENIED") {
      return { state: "denied", scope: "none", accuracy: "reduced" };
    }
    // allowed, but there is no position to be had right now: what was asked for is the grant
    const known = await getPermission().catch(() => undefined);
    if (known?.state === "granted") return known;
    throw error;
  }
}

export const permission: typeof Contract.permission = {
  get: getPermission,
  request: requestPermission,
};

function position({ coords, timestamp }: GeolocationPosition): Contract.GeoPosition {
  return { latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy, epochMs: timestamp };
}

function failure(error: GeolocationPositionError) {
  return new PlatformError(error.code === 1 ? "PERMISSION_DENIED" : "HARDWARE_UNAVAILABLE", error);
}

function settings(options?: Contract.LocationOptions): PositionOptions {
  const result: PositionOptions = { enableHighAccuracy: options?.highAccuracy ?? false };
  if (options?.timeoutMs !== undefined) result.timeout = options.timeoutMs;
  return result;
}

export async function current(options?: Contract.LocationOptions): Promise<Contract.GeoPosition> {
  try {
    return await new Promise<Contract.GeoPosition>((resolve, reject) =>
      geo().getCurrentPosition(p => resolve(position(p)), e => reject(failure(e)), settings(options)));
  } catch (error) { throw webError(error); }
}

export function watch(options?: Contract.LocationOptions & { signal?: AbortSignal }): Feed<Contract.GeoPosition> {
  return latest<Contract.GeoPosition>(async (emit, signal) => {
    const service = geo();
    let id: number | undefined;
    const failed = Promise.withResolvers<never>();
    failed.promise.catch(() => {});
    try {
      id = service.watchPosition(p => emit(position(p)), e => {
        if (e.code === 3) return; // TIMEOUT: no point within timeoutMs; the browser goes on looking
        failed.reject(failure(e));
      }, settings(options));
      await Promise.race([aborted(signal), failed.promise]);
    } catch (error) {
      throw webError(error);
    } finally {
      if (id !== undefined) service.clearWatch(id);
    }
  }, options?.signal);
}

current satisfies typeof Contract.current;
watch satisfies typeof Contract.watch;
