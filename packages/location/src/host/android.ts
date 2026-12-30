import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
// Android: @lapisui/location over the real JNI bridge (@typelith/bindgen-android): LocationManager (Context.getSystemService --cast),
// woven multi-method LocationListener, and LapisHost.requestRuntimePermissions for ACCESS_FINE/COARSE_LOCATION.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { latestFeed } from "@lapisui/capability-types/feed";
import { LapisHost, Lith_android_location_LocationListener, LocationManager, Looper } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { permissionOf, toPosition, chooseProvider } from "./android-map.js";

const LOCATION_SERVICE = "location"; // Context.LOCATION_SERVICE
const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";
const ACCESS_COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION";
const PERMISSION_GRANTED = 0;

function manager(): LocationManager {
  const lm = applicationContext().getSystemService(LOCATION_SERVICE);
  if (lm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return lm;
}

export const getPermission: typeof Contract.getPermission = async () => {
  const app = applicationContext();
  const fine = app.checkSelfPermission(ACCESS_FINE_LOCATION) === PERMISSION_GRANTED;
  const coarse = app.checkSelfPermission(ACCESS_COARSE_LOCATION) === PERMISSION_GRANTED;
  const asked = !fine && !coarse && (LapisHost.permissionAsked(ACCESS_FINE_LOCATION) || LapisHost.permissionAsked(ACCESS_COARSE_LOCATION));
  return permissionOf(fine, coarse, asked);
};

export const requestForeground: typeof Contract.requestForeground = async () => {
  const currentPerm = await getPermission();
  if (currentPerm.state === "granted") return currentPerm;
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION], "request location permission");
  return getPermission();
};

export const current: typeof Contract.current = async (options = {}) => {
  const perm = await getPermission();
  if (perm.state !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const lm = manager();
  const provider = chooseProvider(lm, options.highAccuracy === true, perm.accuracy === "full");
  if (provider === undefined) {
    void lm.close();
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
        void listener.close();
        void looper?.close();
        void lm.close();
        done();
      }
    };
    const listener = Lith_android_location_LocationListener.from(loc => {
      if (loc === undefined) return;
      const pos = toPosition(loc);
      void loc.close();
      settle(() => { resolve(pos); });
    });
    try {
      registered = true;
      lm.requestLocationUpdatesStringLongFloatLocationListenerLooper(provider, 0n, 0, listener, looper);
      if (settled) return;
      // Also accept a fresh cached fix (< 5s old) if the provider already has one (e.g. geo fix sent just before current()).
      const last = lm.getLastKnownLocation(provider);
      if (last !== undefined) {
        const pos = toPosition(last);
        void last.close();
        if (Math.abs(Date.now() - pos.epochMs) < 5000) settle(() => { resolve(pos); });
      }
    } catch (e) {
      settle(() => { reject(e); });
    }
    if (settled) return;
    timer = setTimeout(() => {
      settle(() => { reject(new PlatformError("HARDWARE_UNAVAILABLE", "location request timed out")); });
    }, timeoutMs);
  });
};

function watchProvider(lm: LocationManager, provider: string, minTimeMs: bigint) {
  const feed = latestFeed<Contract.GeoPosition>(async () => {
    try { lm.removeUpdates(listener); } finally {
      try { await listener.close(); } finally { await lm.close(); }
    }
  });
  const listener = Lith_android_location_LocationListener.from(loc => {
    if (loc === undefined) return;
    try { feed.push(toPosition(loc)); } finally { void loc.close(); }
  });
  const looper = Looper.getMainLooper();
  try {
    lm.requestLocationUpdatesStringLongFloatLocationListenerLooper(provider, minTimeMs, 0, listener, looper);
    return feed;
  } catch (e) {
    void listener.close();
    void lm.close();
    throw e;
  } finally {
    void looper?.close();
  }
}

export const watch: typeof Contract.watch = async (options = {}) => {
  const perm = await getPermission();
  if (perm.state !== "granted") throw new PlatformError("PERMISSION_DENIED");
  const lm = manager();
  const provider = chooseProvider(lm, options.highAccuracy === true, perm.accuracy === "full");
  if (provider === undefined) {
    void lm.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no enabled location provider");
  }
  return watchProvider(lm, provider, options.highAccuracy === true ? 500n : 2000n);
};
