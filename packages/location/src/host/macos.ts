// macOS @lapisui/location: CoreLocation through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh)
// and @typelith/bindgen-darwin. Only requestForeground() shows the system's dialog: every other call checks the grant first.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as CL from "../gen/macos.gen.js";

const DEFAULT_TIMEOUT_MS = 30000;
const BEST = -1; // kCLLocationAccuracyBest
const HUNDRED_METERS = 100; // kCLLocationAccuracyHundredMeters

let installed = false;
function install(): void {
  if (!installed) { CL.installTransport(swiftTransport("CoreLocation")); installed = true; }
}

interface Events {
  changed?(): void;
  locations?(positions: readonly Contract.GeoPosition[]): void;
  /** `passing`: there is no position yet, and a running watch keeps trying. */
  failed?(error: PlatformError, passing: boolean): void;
}

/** A manager and the delegate that answers it. Making one reports the authorization once, which is `ready`. */
interface Session extends AsyncDisposable { manager: CL.CLLocationManager; ready: Promise<void>; close(): Promise<void> }

async function position(location: CL.CLLocation): Promise<Contract.GeoPosition> {
  const { latitude, longitude } = location.coordinate();
  return { latitude, longitude, accuracyMeters: location.horizontalAccuracy(), epochMs: location.timestamp() * 1000 };
}

async function session(events: Events): Promise<Session> {
  install();
  const manager = await CL.CLLocationManager.init();
  let changed = (): void => {};
  const ready = new Promise<void>(resolve => { changed = resolve; });
  const delegate = CL.Lith_CLLocationManagerDelegate.init(
    async (from, locations) => {
      const positions: Contract.GeoPosition[] = [];
      for (const location of locations) { positions.push(await position(location)); await location.close(); }
      await from.close();
      events.locations?.(positions);
    },
    async (from, error) => {
      await from.close();
      // kCLErrorDomain 0: no position yet. 1: the user said no
      const code = error.endsWith(" 1") ? "PERMISSION_DENIED" : error.endsWith(" 0") ? "HARDWARE_UNAVAILABLE" : "INTERNAL";
      events.failed?.(new PlatformError(code, `CoreLocation: ${error}`), error.endsWith(" 0"));
    },
    async from => { await from.close(); changed(); events.changed?.(); });
  await manager.setDelegate(delegate);
  const close = async (): Promise<void> => { await manager.close(); await delegate.close(); };
  return { manager, ready, close, [Symbol.asyncDispose]: close };
}

async function state(manager: CL.CLLocationManager): Promise<Contract.LocationPermission> {
  const accuracy = (await manager.accuracyAuthorization()).kind === "fullAccuracy" ? "full" : "reduced";
  const kind = (await manager.authorizationStatus()).kind;
  if (kind === "notDetermined") return { state: "prompt", scope: "none", accuracy };
  if (kind === "denied" || kind === "restricted") return { state: kind, scope: "none", accuracy };
  // macOS has one grant, for as long as the program runs
  return { state: "granted", scope: "foreground", accuracy };
}

export async function getPermission(): Promise<Contract.LocationPermission> {
  await using s = await session({});
  await s.ready;
  return await state(s.manager); // before the manager is closed
}
getPermission satisfies typeof Contract.getPermission;

export async function requestForeground(): Promise<Contract.LocationPermission> {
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
requestForeground satisfies typeof Contract.requestForeground;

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

export async function watch(options?: Contract.LocationOptions): Promise<Feed<Contract.GeoPosition>> {
  let s: Session | undefined;
  const feed = latestFeed<Contract.GeoPosition>(async () => {
    await s?.manager.stopUpdatingLocation();
    await s?.close();
  });
  s = await locating({ locations: all => { for (const p of all) feed.push(p); }, failed: (e, passing) => { if (!passing) feed.fail(e); } }, options);
  await s.manager.startUpdatingLocation();
  return feed;
}
watch satisfies typeof Contract.watch;
