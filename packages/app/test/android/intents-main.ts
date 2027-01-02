// E2E program for @lapisui/app launches() (cold-start VIEW, single-reader SYSTEM_POLICY, warm onNewIntent VIEW, and content:// file streaming).
import { launches } from "@lapisui/app";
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
  // 1. Read cold-start VIEW launch; verify a concurrent second launches() rejects with SYSTEM_POLICY on first read.
  const f1 = launches();
  const dup = launches();
  let dupCode = "none";
  try { await dup[Symbol.asyncIterator]().next(); }
  catch (e) { dupCode = (e as { code?: string }).code ?? String(e); }
  const it1 = f1[Symbol.asyncIterator]();
  const r1 = await it1.next();
  logLine("cold1 " + JSON.stringify(r1.done ? null : r1.value.urls[0] ?? null));
  logLine("dup " + JSON.stringify(dupCode));

  // 2. Warm-start delivery via onNewIntent while LapisActivity is already running.
  logLine("ready_warm");
  const r2 = await it1.next();
  logLine("warm " + JSON.stringify(r2.done ? null : r2.value.urls[0] ?? null));
  await f1.close();

  // 3. Re-open launches() and receive ACTION_VIEW content:// file and stream its exact bytes.
  const f2 = launches();
  logLine("ready_open");
  const r3 = await f2[Symbol.asyncIterator]().next();
  if (!r3.done) {
    const file = r3.value.files[0];
    const text = file !== undefined ? await readTextStream(await file.openStream()) : "";
    logLine("opened " + JSON.stringify({ count: r3.value.files.length, name: file?.name ?? null, mime: file?.mimeType ?? null, text }));
    for (const f of r3.value.files) await f.close();
  }
  await f2.close();
  logLine("done");
}
main().catch((e: unknown) => { logLine("error " + String(e)); });
