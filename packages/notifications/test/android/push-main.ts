// E2E program for @lapisui/notifications/push: NOT_IMPLEMENTED.
import { register, unregister } from "@lapisui/notifications/push";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const reg = await code(() => register());
  const unreg = await code(() => unregister());
  logLine("push " + JSON.stringify({ reg, unreg }));
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
