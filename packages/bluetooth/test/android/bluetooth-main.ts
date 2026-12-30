// E2E program for @lapisui/bluetooth (BluetoothManager / BluetoothLeScanner permission gating + real BLE scan lifecycle).
import { scan } from "@lapisui/bluetooth";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const feed = await scan({ timeoutMs: 4000 });
  logLine("scanning");
  // Keep scan active briefly so test harness can assert registered BLE scanner in `dumpsys bluetooth_manager`
  await new Promise<void>(r => setTimeout(r, 2000));
  await feed.close();
  logLine("stopped");
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
