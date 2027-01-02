// Android @lapisui/location/background over `jni` of `lith:ffi`:
//   permission  get() reports live foreground/background grant; request() re-checks live foreground grant before requesting ACCESS_BACKGROUND_LOCATION
//   watch       NOT_IMPLEMENTED (needs a foreground service)
//   monitor     LocationManager.addProximityAlert geofences routed to LapisReceiver
//   crossings   durable at-least-once crossing feed persisted by LapisReceiver until finish()
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError, type Lease } from "@lapisui/capability-types";
import { aborted, latest, queued } from "@lapisui/capability-types/feed";
import { application, hasPermission, permissionAsked, requestPermissions } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { unescapeTsvField } from "@typelith/bindgen-android/resources";
import { LapisReceiver, LapisReceiver_CrossingListener } from "../../gen/android-background.gen.js";

const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";
const ACCESS_COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION";
const ACCESS_BACKGROUND_LOCATION = "android.permission.ACCESS_BACKGROUND_LOCATION";

function liveGrant(): { fine: boolean; coarse: boolean; background: boolean } {
  return {
    fine: hasPermission(ACCESS_FINE_LOCATION),
    coarse: hasPermission(ACCESS_COARSE_LOCATION),
    background: hasPermission(ACCESS_BACKGROUND_LOCATION),
  };
}

export const permission: typeof Contract.permission = {
  get: async () => {
    const g = liveGrant();
    if (g.fine || g.coarse) {
      return { state: "granted", scope: g.background ? "background" : "foreground", accuracy: g.fine ? "full" : "reduced" };
    }
    const asked = permissionAsked(ACCESS_FINE_LOCATION) || permissionAsked(ACCESS_COARSE_LOCATION);
    return { state: asked ? "denied" : "prompt", scope: "none", accuracy: "reduced" };
  },
  request: async () => {
    // Always re-check the live foreground grant before asking for ACCESS_BACKGROUND_LOCATION (Android two-step rule).
    const before = liveGrant();
    if (!before.fine && !before.coarse) {
      throw new PlatformError("PERMISSION_DENIED", "foreground location permission must be granted before requesting background location");
    }
    if (before.background) {
      return { state: "granted", scope: "background", accuracy: before.fine ? "full" : "reduced" };
    }
    await requestPermissions([ACCESS_BACKGROUND_LOCATION], "request background location permission");
    const after = liveGrant();
    if (!after.fine && !after.coarse) {
      return { state: "denied", scope: "none", accuracy: "reduced" };
    }
    return {
      state: "granted",
      scope: after.background ? "background" : "foreground",
      accuracy: after.fine ? "full" : "reduced",
    };
  },
};

/** Android stops location updates of an application in the background unless a foreground service with its own notification runs. */
async function noBackgroundWatch(): Promise<never> {
  throw new PlatformError("NOT_IMPLEMENTED", "continuous background location is not implemented on Android; use monitor() for regions");
}

export const watch: typeof Contract.watch = opts => latest(noBackgroundWatch, opts?.signal);

class GeofenceLease implements Lease {
  readonly #tokens = new Map<string, number>();

  add(id: string, latitude: number, longitude: number, radius: number): void {
    const token = LapisReceiver.addGeofence(application(), id, latitude, longitude, radius);
    if (token === 0) throw new PlatformError("HARDWARE_UNAVAILABLE");
    this.#tokens.set(id, token);
  }

  /** May be called again for the fences whose removal failed. */
  async close(): Promise<void> {
    const failures: unknown[] = [];
    for (const [id, token] of this.#tokens) {
      try {
        LapisReceiver.removeGeofence(application(), id, token);
        this.#tokens.delete(id);
      } catch (error) {
        failures.push(error instanceof jni.JavaException ? javaError(error) : error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const monitor: typeof Contract.monitor = async fences => {
  const g = liveGrant();
  if ((!g.fine && !g.coarse) || !g.background) {
    throw new PlatformError("PERMISSION_DENIED", "ACCESS_BACKGROUND_LOCATION is required");
  }
  for (const f of fences) {
    if (!f.id || !Number.isFinite(f.latitude) || Math.abs(f.latitude) > 90 || !Number.isFinite(f.longitude) || Math.abs(f.longitude) > 180
        || !Number.isFinite(f.radiusMeters) || f.radiusMeters <= 0) {
      throw new PlatformError("UNSUPPORTED_OPTION", "invalid geofence specification");
    }
  }
  const lease = new GeofenceLease();
  try {
    for (const f of fences) lease.add(f.id, f.latitude, f.longitude, f.radiusMeters);
  } catch (e) {
    await lease.close().catch(() => {}); // the first failure is the one to tell
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
  return lease;
};

export const crossings: typeof Contract.crossings = opts => queued<Contract.Crossing>(async (emit, signal) => {
  const app = application();
  const seen = new Set<string>();
  const enqueue = (deliveryId: string, fenceId: string, transition: "enter" | "exit", epochMs: number): void => {
    if (signal.aborted || seen.has(deliveryId)) return;
    seen.add(deliveryId);
    emit({
      deliveryId, fenceId, transition, epochMs,
      finish: async () => {
        try { LapisReceiver.ackCrossing(app, deliveryId); }
        catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
      },
    });
  };
  // LapisReceiver.onReceive runs on Android's UI thread: timeout: 0 ensures geofence broadcasts never stall it.
  using listener = LapisReceiver_CrossingListener.implement({
    onCrossing(id, fence, entering, ms) {
      if (id !== null && fence !== null) enqueue(id, fence, entering ? "enter" : "exit", Number(ms));
    },
  }, 0).ref();
  let token = 0;
  try {
    token = LapisReceiver.addCrossingListener(listener);
    for (const row of LapisReceiver.pendingCrossings(app) ?? []) {
      if (row === null) continue;
      const parts = row.split("\t");
      if (parts.length < 4) continue;
      const deliveryId = unescapeTsvField(parts[0]!) ?? "";
      const fenceId = unescapeTsvField(parts[1]!) ?? "";
      const transition = parts[2] === "exit" ? "exit" : "enter";
      const epochMs = Number(parts[3]!);
      enqueue(deliveryId, fenceId, transition, epochMs);
    }
    await aborted(signal);
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  } finally {
    if (token !== 0) LapisReceiver.removeCrossingListener(token);
  }
}, opts?.signal);
