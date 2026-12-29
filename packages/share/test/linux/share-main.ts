// Built by ../linux.test.mjs with `lith build` and run in a private desktop session (xdg-desktop-portal + gtk backend, the
// mailto handler logging what it is launched with): share through the Email portal.
import { PlatformError, canShare, prepare, share } from "@lapisui/share";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    const r = await work();
    return typeof r === "object" && r !== null && "status" in r ? JSON.stringify(r) : String(r);
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

async function main(): Promise<void> {
  const fallback = "email";
  console.log("canShare", canShare(), canShare({ text: "hi" }), canShare({ text: "hi", fallback }), canShare({ fallback }), canShare({ text: "x", fallback, files: [{ name: "a", mimeType: "text/plain", size: 1, replay: "reopen", openStream: async () => new ReadableStream() }] }));
  console.log("share", await code(() => share({ title: "Hello & <you>", text: "line one", url: "https://example.org/p?q=1", fallback })));
  const prepared = await prepare({ title: "Prepared", text: "body only", fallback });
  console.log("prepared", await code(() => share(prepared)));
  await prepared.close();
  const attachment = await prepare({ fallback, files: [{ name: "sample.txt", mimeType: "text/plain", size: 5, replay: "once",
    openStream: async () => new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode("hello"));
      controller.close();
    } }),
  }] });
  console.log("attachment", await code(() => share(attachment)));
  await attachment.close();
  console.log("closed", await code(() => share(prepared)));
  console.log("empty", await code(() => share({ fallback })));
  console.log("unasked", await share({ text: "hi" }).catch((e: unknown) => e instanceof PlatformError ? e.code + " " + e.message : String(e)));
}

await main();
