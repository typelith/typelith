// Android: @lapisui/location over `jni` of `lith:ffi`: LocationManager, LocationListener.implement (timeout: 0 on main Looper),
// and shared permission helpers from @typelith/bindgen-android/context.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { hasPermission, permissionAsked, requestPermissions, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { LocationListener, LocationManager, Looper } from "../gen/android.gen.js";
import { chooseProvider, permissionOf, toPosition } from "./android-map.js";

const LOCATION_SERVICE = "location"; // Context.LOCATION_SERVICE
const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";
const ACCESS_COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION";

function manager(): LocationManager {
  using raw = systemService(LOCATION_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return new LocationManager(raw.as("android.location.LocationManager"));
}

async function getPermission(): Promise<Contract.LocationPermission> {
  const fine = hasPermission(ACCESS_FINE_LOCATION);
  const coarse = hasPermission(ACCESS_COARSE_LOCATION);
  const asked = !fine && !coarse && (permissionAsked(ACCESS_FINE_LOCATION) || permissionAsked(ACCESS_COARSE_LOCATION));
  return permissionOf(fine, coarse, asked);
}

export const permission: typeof Contract.permission = {
  get: getPermission,
  request: async () => {
    const currentPerm = await getPermission();
    if (currentPerm.state === "granted") return currentPerm;
    await requestPermissions([ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION], "request location permission");
    return getPermission();
  },
};

export const current: typeof Contract.current = async (options = {}) => {
  const perm = await getPermission();
  if (perm.state !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const lm = manager();
  const provider = chooseProvider(lm, options.highAccuracy === true, perm.accuracy === "full");
  if (provider === undefined) {
    lm.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no enabled location provider");
  }
  const timeoutMs = options.timeoutMs ?? 15000;
  const looper = Looper.getMainLooper();
  return new Promise<Contract.GeoPosition>((resolve, reject) => {
    let settled = false, registered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The one way out: `done` is called whatever releasing the listener does. */
    const settle = (done: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      try {
        if (registered) lm.removeUpdates(listener);
      } catch { /* the answer is there; a late fix finds it settled */ } finally {
        listener.close();
        looper?.close();
        lm.close();
        done();
      }
    };
    // Delivered on the main Looper (Android's UI thread): timeout: 0 ensures location fixes never stall the UI thread.
    const listener = LocationListener.implement({
      onLocationChanged(loc) {
        if (loc === null) return;
        using _l = loc;
        const pos = toPosition(loc);
        settle(() => { resolve(pos); });
      },
      onStatusChanged(_provider, _status, extras) { extras?.close(); },
      onProviderEnabled() {},
      onProviderDisabled() {},
    }, 0).ref();
    try {
      registered = true;
      lm.requestLocationUpdates(provider, 0n, 0, listener, looper);
      if (settled) return;
      // Also accept a fresh cached fix (< 5s old) if the provider already has one (e.g. geo fix sent just before current()).
      using last = lm.getLastKnownLocation(provider);
      if (last !== null) {
        const pos = toPosition(last);
        if (Math.abs(Date.now() - pos.epochMs) < 5000) settle(() => { resolve(pos); });
      }
    } catch (e) {
      settle(() => { reject(e instanceof jni.JavaException ? javaError(e) : e); });
    }
    if (settled) return;
    timer = setTimeout(() => {
      settle(() => { reject(new PlatformError("HARDWARE_UNAVAILABLE", "location request timed out")); });
    }, timeoutMs);
  });
};

export const watch: typeof Contract.watch = (options = {}): Feed<Contract.GeoPosition> => {
  let release: (() => void) | undefined;
  const feed = latestFeed<Contract.GeoPosition>(() => {
    const fn = release;
    release = undefined;
    fn?.();
  }, { signal: options.signal });
  if (feed.closed) return feed;

  void (async () => {
    const perm = await getPermission();
    if (feed.closed) return;
    if (perm.state !== "granted") throw new PlatformError("PERMISSION_DENIED");
    const lm = manager();
    const provider = chooseProvider(lm, options.highAccuracy === true, perm.accuracy === "full");
    if (provider === undefined) {
      lm.close();
      throw new PlatformError("HARDWARE_UNAVAILABLE", "no enabled location provider");
    }
    // Delivered on the main Looper (Android's UI thread): timeout: 0 ensures location fixes never stall the UI thread.
    const listener = LocationListener.implement({
      onLocationChanged(loc) {
        if (loc === null) return;
        using _l = loc;
        feed.push(toPosition(loc));
      },
      onStatusChanged(_provider, _status, extras) { extras?.close(); },
      onProviderEnabled() {},
      onProviderDisabled() {},
    }, 0).ref();
    const stop = (): void => {
      try { lm.removeUpdates(listener); } finally {
        try { listener.close(); } finally { lm.close(); }
      }
    };
    using looper = Looper.getMainLooper();
    try {
      lm.requestLocationUpdates(provider, options.highAccuracy === true ? 500n : 2000n, 0, listener, looper);
    } catch (e) {
      listener.close();
      lm.close();
      throw e instanceof jni.JavaException ? javaError(e) : e;
    }
    if (feed.closed) {
      stop();
      return;
    }
    release = stop;
  })().catch(e => { feed.fail(e instanceof jni.JavaException ? javaError(e) : e); });

  return feed;
};
