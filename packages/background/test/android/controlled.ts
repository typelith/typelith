import type { TaskContext } from "@lapisui/background";
import { logLine } from "../../../bindgen-android/test-support/log.js";

export async function runSync({ id, signal }: TaskContext): Promise<void> {
  if (id === "dev.typelith.e2ebg.throw") {
    await Promise.resolve();
    logLine("throwing");
    throw new Error("deliberate task failure");
  }
  await new Promise<void>(resolve => {
    signal.addEventListener("abort", () => resolve(), { once: true });
    logLine("waiting " + id);
  });
  logLine("aborted " + String(signal.aborted));
}
