// @lapisui/location on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release, and runs it against
// the system bus's GeoClue2 (or a bus without one): each foreground call reports a position or the typed error code.
import { current, permission, watch, PlatformError } from "@lapisui/location";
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
    const p = await permission.get();
    console.log("permission", p.state, p.scope, p.accuracy);
  } catch (e) {
    console.log("permission", e instanceof PlatformError ? e.code : "other");
  }
  console.log("request", await outcome(() => permission.request()));
  console.log("current", await outcome(() => current({ timeoutMs: 3000 })));
  console.log("watch", await outcome(async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 1500);
    try {
      const feed = watch({ signal: ac.signal });
      await feed[Symbol.asyncIterator]().next();
    } finally {
      clearTimeout(timer);
    }
  }));
  console.log("background",
    await outcome(() => background.permission.request()),
    await outcome(() => background.watch()[Symbol.asyncIterator]().next()),
    await outcome(() => background.crossings()[Symbol.asyncIterator]().next()));
}

await main();
