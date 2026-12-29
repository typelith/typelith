// @lapisui/location on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release, and runs it against
// the system bus's GeoClue2 (or a bus without one): each foreground call reports a position or the typed error code.
import { current, getPermission, requestForeground, watch, PlatformError } from "@lapisui/location";
import * as background from "@lapisui/location/background";

async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (e) {
    return e instanceof PlatformError ? e.code : "other";
  }
}

async function main(): Promise<void> {
  try {
    const p = await getPermission();
    console.log("permission", p.state, p.scope, p.accuracy);
  } catch (e) {
    console.log("permission", e instanceof PlatformError ? e.code : "other");
  }
  console.log("requestForeground", await outcome(requestForeground));
  console.log("current", await outcome(() => current({ timeoutMs: 3000 })));
  console.log("watch", await outcome(async () => { const feed = await watch(); await feed.close(); }));
  console.log("background", await outcome(() => background.requestBackground({ state: "granted", scope: "foreground", accuracy: "full" })),
    await outcome(() => background.watchBackground()), await outcome(() => background.crossings()));
}

await main();
