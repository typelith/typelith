import { test } from "node:test";
import assert from "node:assert/strict";
import { openSession, readingAvailable, writeNdef } from "../src/host/web.ts";

const options = { technology: "ndef", purpose: "Read label" };
test("Web NFC probes without prompting, scans once and snapshots the DataView range", async () => {
  assert.equal(await readingAvailable(), false);
  await assert.rejects(openSession(options), { code: "UNSUPPORTED_OS" });
  let scan, written;
  globalThis.NDEFReader = class extends EventTarget {
    async scan({ signal }) {
      scan = signal;
      const data = new DataView(Uint8Array.of(1, 2, 3).buffer, 1, 1);
      this.dispatchEvent(Object.assign(new Event("reading"), {
        serialNumber: "ab", message: { records: [{ recordType: "mime", mediaType: "text/plain", data }] },
      }));
    }
    async write({ records }) { written = records; }
  };
  assert.equal(await readingAvailable(), true);
  await assert.rejects(openSession({ ...options, technology: "iso7816" }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(scan, undefined);
  const tag = await openSession(options);
  assert.equal(scan.aborted, true);
  assert.equal(tag.serialNumber, "ab");
  const records = await tag.readNdef();
  assert.deepEqual(records[0].data, Uint8Array.of(2));
  await writeNdef(records);
  assert.deepEqual(written, records);
  await assert.rejects(tag.transceive(), { code: "UNSUPPORTED_OPTION" });
  await tag[Symbol.asyncDispose]();
  await assert.rejects(tag.readNdef(), { code: "HARDWARE_UNAVAILABLE" });
});

test("permission and cancellation are distinct and both release the reader", async () => {
  let signal;
  globalThis.NDEFReader = class extends EventTarget {
    async scan(opts) { signal = opts.signal; throw new DOMException("", "NotAllowedError"); }
  };
  await assert.rejects(openSession(options), { code: "PERMISSION_DENIED" });
  assert.equal(signal.aborted, true);
  const abort = new AbortController();
  const pending = openSession({ ...options, signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { code: "USER_CANCELLED" });
  assert.equal(signal.aborted, true);
});
