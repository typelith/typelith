// E2E test program for @lapisui/nfc on Android.
import { PlatformError, openSession, readingAvailable, writeNdef } from "@lapisui/nfc";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  try {
    const available = await readingAvailable();
    let openErr = "";
    try {
      await openSession({ purpose: "e2e", technology: "ndef" });
    } catch (e) {
      openErr = e instanceof PlatformError ? e.code : String(e);
    }
    let writeErr = "";
    try {
      await writeNdef([{ recordType: "text", lang: "en", data: new Uint8Array([72, 105]) }]);
    } catch (e) {
      writeErr = e instanceof PlatformError ? e.code : String(e);
    }
    logLine("nfc " + JSON.stringify({ available, openErr, writeErr }));
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();
