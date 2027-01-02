// E2E program: main isolate + two Workers race createKey on the same new id across many rounds.
import { Worker } from "lith:worker";
import { createKey, removeKey } from "@lapisui/keychain/signing";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const hex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");

interface Reply { readonly ok: boolean; readonly id: string; readonly pub?: string; readonly err?: string }

function spawnWorker(): Promise<Worker> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./signing-worker.ts", import.meta.url));
    const onMsg = (m: unknown): void => {
      if (m === "ready") { w.off("message", onMsg); resolve(w); }
    };
    w.on("message", onMsg);
    w.on("error", reject);
  });
}

function ask(w: Worker, id: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const onMsg = (m: unknown): void => { w.off("message", onMsg); resolve(m as Reply); };
    w.on("message", onMsg);
    w.on("error", reject);
    w.postMessage({ id });
  });
}

async function localCreate(id: string): Promise<Reply> {
  try {
    const key = await createKey(id);
    return { ok: true, id, pub: hex(key.publicKey) };
  } catch (e) {
    return { ok: false, id, err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

async function main(): Promise<void> {
  const [w1, w2] = await Promise.all([spawnWorker(), spawnWorker()]);
  const rounds = 12;
  const failures: string[] = [];
  for (let i = 0; i < rounds; i++) {
    const id = `worker-race-${i}`;
    const results = await Promise.all([ask(w1, id), ask(w2, id), localCreate(id)]);
    for (let j = 0; j < results.length; j++) {
      const r = results[j]!;
      if (!r.ok) failures.push(`r${i}#${j}: ${r.err}`);
    }
    const pubs = new Set(results.filter(r => r.ok).map(r => r.pub));
    if (pubs.size !== 1) failures.push(`r${i}: mismatched keys (${pubs.size})`);
    await removeKey(id);
  }
  w1.postMessage("stop");
  w2.postMessage("stop");
  logLine("workers " + JSON.stringify({ rounds, failures }));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
