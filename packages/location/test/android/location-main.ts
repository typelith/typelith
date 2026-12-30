// E2E program for @lapisui/location on Android: runtime permission dialog + current() + watch() driven by `adb emu geo fix`.
import { current, getPermission, requestForeground, watch } from "@lapisui/location";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<string> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  logLine("before " + JSON.stringify({
    permission: await getPermission(),
    currentDenied: await code(() => current({ timeoutMs: 3000 })),
  }));

  logLine("requesting_perm");
  const req = await requestForeground();
  logLine("granted " + JSON.stringify({ req, perm: await getPermission() }));

  logLine("awaiting_current");
  const p1 = await current({ highAccuracy: true, timeoutMs: 20000 });
  logLine("current " + JSON.stringify(p1));

  const feed = await watch({ highAccuracy: true });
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
