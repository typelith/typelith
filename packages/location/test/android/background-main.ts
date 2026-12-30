// E2E program for @lapisui/location/background: full Android two-step ACCESS_BACKGROUND_LOCATION flow,
// and LocationManager.addProximityAlert geofence crossings.
import { existsSync } from "lith:fs";
import { requestForeground } from "@lapisui/location";
import { crossings, monitor, requestBackground, watchBackground } from "@lapisui/location/background";
import { backgroundApplicationContext } from "../../src/host/background/android-bridge.js";
import { LapisReceiver } from "../../src/gen/android-background.gen.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  // 1. Calling requestBackground before live foreground grant must reject with PERMISSION_DENIED
  const beforeFg = await code(() => requestBackground({ state: "granted", scope: "foreground", accuracy: "full" }));
  logLine("before_fg " + JSON.stringify(beforeFg));

  // 2. Step 1 of Android two-step rule: request foreground location interactively
  logLine("requesting_fg");
  const fg = await requestForeground();
  logLine("fg_granted " + JSON.stringify(fg));
  if (fg.state !== "granted") throw new Error("expected foreground grant");

  // 3. With foreground-only grant, monitor must still reject with PERMISSION_DENIED; watchBackground is never available
  logLine("before_bg " + JSON.stringify({
    watch: await code(() => watchBackground()),
    monitorDenied: await code(() => monitor([{ id: "hq", latitude: 37.7749, longitude: -122.4194, radiusMeters: 500 }])),
  }));

  // 4. Step 2 of Android two-step rule: request ACCESS_BACKGROUND_LOCATION via real PermissionController UI
  logLine("requesting_bg");
  const bgPerm = await requestBackground(fg);
  logLine("bg_granted " + JSON.stringify(bgPerm));
  if (bgPerm.state !== "granted" || bgPerm.scope !== "background") {
    throw new Error("background permission was not granted: " + JSON.stringify(bgPerm));
  }

  // 5. Register real proximity alert geofence + open crossings feed
  let lease;
  try {
    // Another Worker had this fence in Tokyo; monitor() replaces it, and the end of its lease changes nothing.
    const app = backgroundApplicationContext();
    const old = LapisReceiver.addGeofence(app, "hq", 35.6895, 139.6917, 500);
    if (!old) throw new Error("no geofence");
    lease = await monitor([{ id: "hq", latitude: 37.7749, longitude: -122.4194, radiusMeters: 500 }]);
    LapisReceiver.removeGeofence(app, "hq", old);
  } catch (e) {
    throw new Error("monitor failed: " + String(e));
  }
  const feed = await crossings();
  logLine("monitoring");
  logLine("watch " + JSON.stringify(await code(() => watchBackground())));

  // 6. Wait for crossing event delivered through LapisReceiver -> crossings()
  const iter = feed[Symbol.asyncIterator]();
  const c = await iter.next();
  if (!c.done) {
    await c.value.ack();
    logLine("crossing " + JSON.stringify({ fenceId: c.value.fenceId, transition: c.value.transition, hasId: c.value.deliveryId.length > 0 }));
  }
  await feed.close();
  while (!existsSync("/data/local/tmp/lith-fences-seen")) await new Promise<void>(resolve => setTimeout(resolve, 100)); // the host test looks at them
  await lease.close();
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
