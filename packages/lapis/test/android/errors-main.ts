// Built by errors.test.mjs. What a user's program can cause is the program of the corpus; the panic needs a module of this package.
import { createLapisHost } from "lith:native:lapis";
import { run } from "../../../../tests/trace/own/errors-through-runtime/run.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const host = createLapisHost(), node = host.createElement(1);
function caught(what: string, fn: () => void): void {
  try { fn(); logLine(what + " no error"); } catch (e) { logLine(what + " " + (e as Error).name + ": " + (e as Error).message); }
}

async function main(): Promise<void> {
  await run(logLine);
  caught("panic", () => { host.setStyleValue(node, -1, 0, 0); });
  caught("refusal", () => { host.createElement(0); });
  logLine("alive " + host.liveCount());
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
