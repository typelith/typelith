// E2E program for @lapisui/location on Android: runtime permission dialog + current() + watch() driven by `adb emu geo fix`.
import { current, permission, watch } from "@lapisui/location";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<string> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const deniedFeed = watch(); // returns synchronously; error arrives on first read
  logLine("before " + JSON.stringify({
    permission: await permission.get(),
    currentDenied: await code(() => current({ timeoutMs: 3000 })),
    watchDenied: await code(() => deniedFeed[Symbol.asyncIterator]().next()),
  }));

  logLine("requesting_perm");
  const req = await permission.request();
  logLine("granted " + JSON.stringify({ req, perm: await permission.get() }));

  logLine("awaiting_current");
  const p1 = await current({ highAccuracy: true, timeoutMs: 20000 });
  logLine("current " + JSON.stringify(p1));

  const feed = watch({ highAccuracy: true });
  logLine("watching");
  for await (const pos of feed) {
    logLine("watch " + JSON.stringify(pos));
    if (Math.abs(pos.latitude - 35.6895) < 0.05 && Math.abs(pos.longitude - 139.6917) < 0.05) {
      await feed.close();
      break;
    }
  }
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
