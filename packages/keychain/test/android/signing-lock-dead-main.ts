// E2E program: a Worker acquires the signing lock and is terminated before releasing it;
// main must still be able to create a signing key instead of timing out forever.
import { Worker } from "lith:worker";
import { createKey, removeKey } from "@lapisui/keychain/signing";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const hex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");

async function main(): Promise<void> {
  const w = new Worker(new URL("./signing-lock-dead-worker.ts", import.meta.url));
  await new Promise<void>((resolve, reject) => {
    w.on("message", (m: unknown) => { if (m === "acquired") resolve(); });
    w.on("error", reject);
  });
  await w.terminate();

  const id = "after-dead-worker";
  try {
    const key = await createKey(id);
    await removeKey(id);
    logLine("recovered " + JSON.stringify({ ok: true, len: hex(key.publicKey).length }));
  } catch (e) {
    logLine("recovered " + JSON.stringify({ ok: false, err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
  }
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
