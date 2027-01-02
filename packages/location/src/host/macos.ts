// macOS @lapisui/location: CoreLocation through `lith bindgen objc --ffi` (../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// Only permission.request() shows the system's dialog: every other call checks the grant first.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { objcError } from "@lapisui/capability-types/objc";
import { execPath } from "lith:process";
import * as CL from "../gen/macos.gen.js";

const DEFAULT_TIMEOUT_MS = 30000;
const BEST = -1; // kCLLocationAccuracyBest
const HUNDRED_METERS = 100; // kCLLocationAccuracyHundredMeters
const CL_DOMAIN = "kCLErrorDomain";

interface Events {
  changed?(): void;
  locations?(positions: readonly Contract.GeoPosition[]): void;
  /** `passing`: there is no position yet, and a running watch keeps trying. */
  failed?(error: PlatformError, passing: boolean): void;
}

/** A manager and the delegate that answers it. Making one reports the authorization once, which is `ready`. */
interface Session extends AsyncDisposable { manager: CL.CLLocationManager; ready: Promise<void>; close(): Promise<void> }

function position(location: CL.CLLocation): Contract.GeoPosition {
  const { latitude, longitude } = location.coordinate;
  using ts = location.timestamp;
  return { latitude, longitude, accuracyMeters: location.horizontalAccuracy, epochMs: ts.timeIntervalSince1970 * 1000 };
}

async function session(events: Events): Promise<Session> {
  const manager = await CL.CLLocationManager.init();
  let changed = (): void => {};
  const ready = new Promise<void>(resolve => { changed = resolve; });
  const delegate = CL.implementCLLocationManagerDelegate({
    locationManagerDidUpdateLocations(from, locations) {
      const positions: Contract.GeoPosition[] = [];
      for (const location of locations) {
        using loc = location;
        positions.push(position(loc));
      }
      from.close();
      events.locations?.(positions);
    },
    locationManagerDidFailWithError(from, error) {
      from.close();
      // kCLErrorDomain 0: no position yet. 1: the user said no
      const passing = error.domain === CL_DOMAIN && error.code === 0;
      const mapped = objcError(error, e => e.domain !== CL_DOMAIN ? undefined : e.code === 1 ? "PERMISSION_DENIED" : e.code === 0 ? "HARDWARE_UNAVAILABLE" : undefined);
      events.failed?.(mapped, passing);
    },
    locationManagerDidChangeAuthorization(from) {
      from.close();
      changed();
      events.changed?.();
    },
  }).ref();
  await manager.setDelegate(delegate);
  const close = async (): Promise<void> => {
    await manager.setDelegate(null);
    manager.close();
    delegate.close();
  };
  return { manager, ready, close, [Symbol.asyncDispose]: close };
}

async function state(manager: CL.CLLocationManager): Promise<Contract.LocationPermission> {
  const accuracy = (await manager.getAccuracyAuthorization()) === CL.CLAccuracyAuthorizationFullAccuracy ? "full" : "reduced";
  const status = await manager.getAuthorizationStatus();
  if (status === CL.kCLAuthorizationStatusNotDetermined) return { state: "prompt", scope: "none", accuracy };
  if (status === CL.kCLAuthorizationStatusDenied) return { state: "denied", scope: "none", accuracy };
  if (status === CL.kCLAuthorizationStatusRestricted) return { state: "restricted", scope: "none", accuracy };
  // macOS has one grant, for as long as the program runs
  return { state: "granted", scope: "foreground", accuracy };
}

async function getPermission(): Promise<Contract.LocationPermission> {
  await using s = await session({});
  await s.ready;
  return await state(s.manager); // before the manager is closed
}

async function requestPermission(): Promise<Contract.LocationPermission> {
  // the system attributes a program outside a bundle to whoever started it
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "location access needs an application bundle");
  let answered: (() => void) | undefined;
  await using s = await session({ changed: () => answered?.() });
  await s.ready;
  const before = await state(s.manager);
  if (before.state !== "prompt") return before;
  const answer = new Promise<void>(resolve => { answered = resolve; });
  await s.manager.requestWhenInUseAuthorization();
  await answer;
  return await state(s.manager); // before the manager is closed
}

export const permission: typeof Contract.permission = {
  get: getPermission,
  request: requestPermission,
};

/** A session that may locate, set to the accuracy asked for. */
async function locating(events: Events, options: Contract.LocationOptions | undefined): Promise<Session> {
  const s = await session(events);
  try {
    await s.ready;
    if ((await state(s.manager)).state !== "granted") throw new PlatformError("PERMISSION_DENIED");
    await s.manager.setDesiredAccuracy(options?.highAccuracy === true ? BEST : HUNDRED_METERS);
  } catch (error) {
    await s.close();
    throw error;
  }
  return s;
}

export async function current(options?: Contract.LocationOptions): Promise<Contract.GeoPosition> {
  let found = (_p: Contract.GeoPosition): void => {};
  let failed = (_e: PlatformError): void => {};
  const answer = new Promise<Contract.GeoPosition>((resolve, reject) => { found = resolve; failed = reject; });
  await using s = await locating({ locations: all => { const last = all.at(-1); if (last) found(last); }, failed: e => failed(e) }, options);
  const timer = setTimeout(() => failed(new PlatformError("HARDWARE_UNAVAILABLE", "no position in time")), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    await s.manager.requestLocation();
    return await answer;
  } finally {
    clearTimeout(timer);
  }
}
current satisfies typeof Contract.current;

export function watch(options?: Contract.LocationOptions & { signal?: AbortSignal }): Feed<Contract.GeoPosition> {
  return latest<Contract.GeoPosition>(async (emit, signal) => {
    const failed = Promise.withResolvers<never>();
    failed.promise.catch(() => {});
    await using s = await locating({
      locations: all => { for (const p of all) emit(p); },
      failed: (e, passing) => { if (!passing) failed.reject(e); },
    }, options);
    if (signal.aborted) return;
    await s.manager.startUpdatingLocation();
    try {
      await Promise.race([aborted(signal), failed.promise]);
    } finally {
      await s.manager.stopUpdatingLocation();
    }
  }, options?.signal);
}
watch satisfies typeof Contract.watch;
