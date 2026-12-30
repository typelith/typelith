// E2E program for @lapisui/app deepLinks + openItems (cold-start VIEW, unacked replay, warm onNewIntent VIEW, and SEND openItems).
import { deepLinks, openItems } from "@lapisui/app";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function readTextStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) { chunks.push(value); total += value.byteLength; }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(out);
}

async function main(): Promise<void> {
  // 1. Read cold-start deepLink without acking, then close feed.
  const f1 = deepLinks({ consumer: "e2e", start: "pending" });
  const r1 = await f1[Symbol.asyncIterator]().next();
  logLine("cold1 " + JSON.stringify(r1.done ? null : r1.value.url));
  await f1.close();

  // 2. Re-open same consumer: unacked cold-start link must replay; ack it, then wait for warm onNewIntent link.
  const f2 = deepLinks({ consumer: "e2e", start: "pending" });
  const it2 = f2[Symbol.asyncIterator]();
  const r2 = await it2.next();
  if (!r2.done) {
    logLine("cold2 " + JSON.stringify(r2.value.url));
    await r2.value.ack();
  }
  logLine("ready_warm");
  const r3 = await it2.next();
  if (!r3.done) {
    logLine("warm " + JSON.stringify(r3.value.url));
    await r3.value.ack();
  }
  await f2.close();

  // 3. Receive ACTION_SEND content:// file via openItems and stream its exact bytes.
  const f3 = openItems({ consumer: "e2e" });
  logLine("ready_open");
  const r4 = await f3[Symbol.asyncIterator]().next();
  if (!r4.done) {
    const file = r4.value.selection.files[0];
    const text = file !== undefined ? await readTextStream(await file.openStream()) : "";
    logLine("opened " + JSON.stringify({ count: r4.value.selection.files.length, name: file?.name ?? null, mime: file?.mimeType ?? null, text }));
    await r4.value.selection.close();
    await r4.value.ack();
  }
  await f3.close();
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
