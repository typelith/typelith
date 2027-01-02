// Worker for signing-lock-dead-main.ts: acquires the signing process lock and holds it without releasing until terminated.
import { parentPort } from "lith:worker";
import { LapisHost, Runnable } from "../../src/gen/android-signing.gen.js";

async function run(): Promise<void> {
  const holder = Runnable.implement({ run() {} }, 0);
  const token = await LapisHost.acquireLock("keychain.signing", holder, 15_000);
  if (token === 0) throw new Error("could not acquire");
  parentPort!.postMessage("acquired");
  // Stay alive holding the lock (and holder proxy) until main terminates this Worker.
  setInterval(() => { void holder; }, 60_000);
}

run().catch(e => { throw e; });
