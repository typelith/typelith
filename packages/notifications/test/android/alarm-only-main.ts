// Built by ../android-alarm.test.mjs. It imports /alarm alone: what that entry declares must be enough for the notice to appear.
import { schedule } from "@lapisui/notifications/alarm";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  try {
    await schedule({ id: "empty-body", title: "Empty body", body: "" }, Date.now() + 2000);
    await schedule({ id: "no-body", title: "No body" }, Date.now() + 2000);
    logLine("scheduled");
  } catch (e) {
    logLine("refused " + String((e as { code?: string }).code));
  }
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
