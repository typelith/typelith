import { requestRuntimePermissions, unescapeTsvField } from "@typelith/bindgen-android/resources";
// Android @lapisui/location/background (isolated module location_background_android):
//   requestBackground  re-checks live foreground grant before requesting ACCESS_BACKGROUND_LOCATION
//   watchBackground    NOT_IMPLEMENTED (needs a foreground service)
//   monitor            LocationManager.addProximityAlert geofences routed to LapisReceiver
//   crossings          durable at-least-once crossing feed persisted by LapisReceiver until ack()
import type * as Contract from "../../contract.d.ts";
import { PlatformError, type Lease } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import {
  LapisHost, LapisReceiver, type Context,
} from "../../gen/android-background.gen.js";
import { backgroundApplicationContext } from "./android-bridge.js";

const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";
const ACCESS_COARSE_LOCATION = "android.permission.ACCESS_COARSE_LOCATION";
const ACCESS_BACKGROUND_LOCATION = "android.permission.ACCESS_BACKGROUND_LOCATION";
const PERMISSION_GRANTED = 0;

function liveGrant(app: Context): { fine: boolean; coarse: boolean; background: boolean } {
  return {
    fine: app.checkSelfPermission(ACCESS_FINE_LOCATION) === PERMISSION_GRANTED,
    coarse: app.checkSelfPermission(ACCESS_COARSE_LOCATION) === PERMISSION_GRANTED,
    background: app.checkSelfPermission(ACCESS_BACKGROUND_LOCATION) === PERMISSION_GRANTED,
  };
}

export const requestBackground: typeof Contract.requestBackground = async _grant => {
  const app = backgroundApplicationContext();
  // Always re-check the live foreground grant before asking for ACCESS_BACKGROUND_LOCATION (Android two-step rule).
  const before = liveGrant(app);
  if (!before.fine && !before.coarse) {
    throw new PlatformError("PERMISSION_DENIED", "foreground location permission must be granted before requesting background location");
  }
  if (before.background) {
    return { state: "granted", scope: "background", accuracy: before.fine ? "full" : "reduced" };
  }
  await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [ACCESS_BACKGROUND_LOCATION], "request background location permission");
  const after = liveGrant(app);
  if (!after.fine && !after.coarse) {
    return { state: "denied", scope: "none", accuracy: "reduced" };
  }
  return {
    state: "granted",
    scope: after.background ? "background" : "foreground",
    accuracy: after.fine ? "full" : "reduced",
  };
};

/** Android stops location updates of an application in the background unless a foreground service with its own notification runs. */
export const watchBackground: typeof Contract.watchBackground = async () => {
  throw new PlatformError("NOT_IMPLEMENTED", "continuous background location is not implemented on Android; use monitor() for regions");
};

class GeofenceLease implements Lease {
  readonly #app: Context;
  readonly #tokens = new Map<string, number>();

  constructor(app: Context) { this.#app = app; }

  add(id: string, latitude: number, longitude: number, radius: number): void {
    const token = LapisReceiver.addGeofence(this.#app, id, latitude, longitude, radius);
    if (token === 0) throw new PlatformError("HARDWARE_UNAVAILABLE");
    this.#tokens.set(id, token);
  }

  /** May be called again for the fences whose removal failed. */
  async close(): Promise<void> {
    const failures: unknown[] = [];
    for (const [id, token] of this.#tokens) {
      try {
        LapisReceiver.removeGeofence(this.#app, id, token);
        this.#tokens.delete(id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const monitor: typeof Contract.monitor = async fences => {
  const app = backgroundApplicationContext();
  const g = liveGrant(app);
  if ((!g.fine && !g.coarse) || !g.background) {
    throw new PlatformError("PERMISSION_DENIED", "ACCESS_BACKGROUND_LOCATION is required");
  }
  for (const f of fences) {
    if (!f.id || !Number.isFinite(f.latitude) || Math.abs(f.latitude) > 90 || !Number.isFinite(f.longitude) || Math.abs(f.longitude) > 180
        || !Number.isFinite(f.radiusMeters) || f.radiusMeters <= 0) {
      throw new PlatformError("UNSUPPORTED_OPTION", "invalid geofence specification");
    }
  }
  const lease = new GeofenceLease(app);
  try {
    for (const f of fences) lease.add(f.id, f.latitude, f.longitude, f.radiusMeters);
  } catch (e) {
    await lease.close().catch(() => {}); // the first failure is the one to tell
    throw e;
  }
  return lease;
};

export const crossings: typeof Contract.crossings = async () => {
  const app = backgroundApplicationContext();
  const seen = new Set<string>();
  const feed = queuedFeed<Contract.Crossing>(() => { LapisReceiver.removeCrossingListener(token); });
  function enqueue(deliveryId: string, fenceId: string, transition: "enter" | "exit", epochMs: number): void {
    if (seen.has(deliveryId)) return;
    seen.add(deliveryId);
    feed.push({ deliveryId, fenceId, transition, epochMs,
      ack: async () => { LapisReceiver.ackCrossing(app, deliveryId); } });
  }
  const token = LapisReceiver.addCrossingListener((id, fence, entering, ms) => {
    if (id !== undefined && fence !== undefined) enqueue(id, fence, entering ? "enter" : "exit", Number(ms));
  });
  try {
    for (const row of LapisReceiver.pendingCrossings(app) ?? []) {
      if (row === undefined) continue;
      const parts = row.split("\t");
      if (parts.length < 4) continue;
      const deliveryId = unescapeTsvField(parts[0]!) ?? "";
      const fenceId = unescapeTsvField(parts[1]!) ?? "";
      const transition = parts[2] === "exit" ? "exit" : "enter";
      const epochMs = Number(parts[3]!);
      enqueue(deliveryId, fenceId, transition, epochMs);
    }
    return feed;
  } catch (e) {
    await feed.close();
    throw e;
  }
};
