// ../android.test.mjs: network and provider I/O without runtime permissions.
import { existsSync, readdirSync, statSync, utimesSync } from "lith:fs";
import { application } from "../../../bindgen-android/src/context.js";
import { ffiDocument } from "../../../bindgen-android/src/document.js";
import { LapisDocument, LapisDocument_Callback, Uri } from "../../../app/src/gen/android.gen.js";
import { prepare, share } from "../../../share/src/index.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const makeCallback = (onResult: (chunk: Uint8Array | null, code: string | null, message: string | null) => void) =>
  LapisDocument_Callback.implement({ onResult }, 0);

async function providers(): Promise<void> {
  const root = "/data/user/0/dev.typelith.e2enet/cache/lith-shared";
  const name = "prepared-" + Date.now() + ".txt";
  const payload: Parameters<typeof prepare>[0] = { files: [{
    name, mimeType: "text/plain", size: 1, replay: "reopen",
    async openStream() { return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([65])); c.close(); } }); },
  }] };
  const prepared = await prepare(payload);
  const token = readdirSync(root).find(id => existsSync(root + "/" + id + "/" + name));
  if (!token) throw new Error("missing staged file");
  const bucket = root + "/" + token;
  const file = bucket + "/" + name;
  utimesSync(bucket, 1, 1);
  await (await prepare(payload)).close();
  if (!existsSync(file)) throw new Error("expired a live preparation");

  // Simulate the provider's open job starting after the abort has already released the document.
  const app = application();
  {
    using uri = Uri.parse("content://dev.typelith.e2enet.lith.fileprovider/" + token + "/" + name)!;
    {
      using rawControl = LapisDocument.at(app, uri)!;
      const control = ffiDocument(rawControl, makeCallback);
      await new Promise<void>((resolve, reject) => control.open((_chunk, code) => {
        if (code === undefined) resolve();
        else reject(new Error("control open failed " + code));
      }));
      control.release();
    }
    {
      using rawDoc = LapisDocument.at(app, uri)!;
      const doc = ffiDocument(rawDoc, makeCallback);
      doc.release();
      const error = await new Promise<string | undefined>(resolve => doc.open((_chunk, code) => resolve(code)));
      if (error !== "INTERNAL") throw new Error("opened a released document");
    }
  }

  await cancelled("/data/user/0/dev.typelith.e2enet/cache/");

  const before = Date.now();
  await share(prepared);
  await prepared.close();
  if (statSync(bucket).mtimeMs < before - 1000) throw new Error("retention did not restart at handoff");
  await (await prepare(payload)).close();
  if (!existsSync(file)) throw new Error("expired a recent handoff");

  // Age the submitted file after checking the renewal. The host requests ART collection in this process.
  utimesSync(bucket, 1, 1);
  logLine("share closed");
  for (let i = 0; i < 50 && existsSync(file); i++) {
    await sleep(200);
    await (await prepare(payload)).close();
  }
  if (existsSync(file)) throw new Error("expired handoff still held after collection");
}

/** Releases documents that keep their reader waiting: pipes, which the host test makes and holds. */
async function cancelled(cache: string): Promise<void> {
  logLine("pipes wanted");
  while (!existsSync(cache + "held")) await sleep(100);
  const app = application();
  for (const what of ["held", "silent"]) { // one has a writer that writes nothing, the other has nobody at its other end: opening it waits
    using uri = Uri.parse("file://" + cache + what)!;
    using rawDoc = LapisDocument.at(app, uri)!;
    const doc = ffiDocument(rawDoc, makeCallback);
    const said = new Promise<string | undefined>(resolve => {
      if (what === "silent") doc.open((_chunk, code) => resolve(code));
      else doc.open((_chunk, code) => { if (code === undefined) doc.read(16, (_c, end) => resolve(end)); else resolve("open " + code); });
    });
    await sleep(1000);
    const start = Date.now();
    doc.release();
    const took = Date.now() - start;
    if (what === "silent") logLine("released silent");
    const end = await Promise.race([said, sleep(15000).then(() => "still waiting")]);
    logLine(`cancelled ${what} ${end} ${took < 500 ? "at once" : took + " ms"}`);
  }
}

try {
  const r = await fetch("http://127.0.0.1:18080/");
  logLine(`fetched ${r.status} ${await r.text()}`);
  await providers();
  logLine("providers done");
} catch (e) {
  logLine("error " + String(e));
}
