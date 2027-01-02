// Worker for signing-workers-main.ts: races createKey against the main isolate and a sibling Worker.
import { parentPort } from "lith:worker";
import { createKey } from "@lapisui/keychain/signing";

const hex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");

parentPort!.on("message", async (msg: unknown) => {
  if (msg === "stop") {
    parentPort!.close();
    return;
  }
  const { id } = msg as { id: string };
  try {
    const key = await createKey(id);
    parentPort!.postMessage({ ok: true, id, pub: hex(key.publicKey) });
  } catch (e) {
    parentPort!.postMessage({ ok: false, id, err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
  }
});

parentPort!.postMessage("ready");
