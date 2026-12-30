// The e2e program of test/android.test.mjs for @lapisui/share: reports through android.util.Log (tag LithE2E).
import { existsSync } from "lith:fs";
import { canShare, prepare, share } from "@lapisui/share";
import type { Source } from "@lapisui/capability-types";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { return await f(); } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

function bytesSource(name: string, mimeType: string, data: Uint8Array): Source {
  return {
    name, mimeType, size: data.byteLength, replay: "reopen",
    async openStream() {
      return new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(data); c.close(); },
      });
    },
  };
}

async function main(): Promise<void> {
  const sample = bytesSource("lith-note.txt", "text/plain", new TextEncoder().encode("hello from lith share file"));
  logLine("can " + JSON.stringify({ none: canShare(), text: canShare({ text: "x" }), empty: canShare({}), files: canShare({ files: [sample] }) }));
  logLine("refused " + JSON.stringify({ empty: await code(() => share({})), badUrl: await code(() => share({ url: "nope" })) }));
  const prepared = await prepare({ title: "lith e2e title", text: "lith e2e text ✓", url: "https://example.com/share?a=1" });
  logLine("shared " + JSON.stringify(await share(prepared)));
  await prepared.close();
  // The test looks at this chooser and closes it first, however long that takes: Back would close the next one.
  while (!existsSync("/data/local/tmp/lith-share-next")) await pause(200);
  const preparedFile = await prepare({ title: "lith file title", files: [sample] });
  logLine("shared_file " + JSON.stringify(await share(preparedFile)));
  await preparedFile.close();
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
