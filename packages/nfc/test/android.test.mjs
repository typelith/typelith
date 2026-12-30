// @lapisui/nfc on Android: NDEF codec unit tests + drift check + dev/release E2E against NfcAdapter.
// Emulator lith35 has no NFC hardware; live tag tap & IsoDep transceive are explicitly marked NOT RUN.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { decodeNdefFrame, encodeNdefMessage } from "../src/host/android-map.ts";
import { afterPrefix, buildApk, installAndStart, registerDriftTest, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2enfc";
const skip = skipReason();
registerDriftTest(test, assert, PKG);

test("NDEF message encoder and binary frame decoder round-trip text/mime records", () => {
  const encoded = encodeNdefMessage([
    { recordType: "text", lang: "en", data: new Uint8Array([72, 105]) },
    { recordType: "mime", mediaType: "text/plain", data: new Uint8Array([65, 66]) },
  ]);
  assert.ok(encoded.byteLength > 10);
  // First record has MB=1, ME=0, SR=1, TNF=1 -> 0x91; last record has MB=0, ME=1, SR=1, TNF=2 -> 0x52
  assert.equal(encoded[0], 0x91);

  // Build a LapisNfc.readNdef binary frame for 1 text record ("en", "Hi")
  const type = new TextEncoder().encode("T");
  const payload = new Uint8Array([2, 101, 110, 72, 105]);
  const buf = new ArrayBuffer(4 + 2 + 4 + type.length + 4 + 4 + payload.length);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let p = 0;
  dv.setUint32(p, 1, false); p += 4;
  dv.setUint16(p, 1, false); p += 2; // TNF_WELL_KNOWN
  dv.setUint32(p, type.length, false); p += 4; u8.set(type, p); p += type.length;
  dv.setUint32(p, 0, false); p += 4; // id len
  dv.setUint32(p, payload.length, false); p += 4; u8.set(payload, p);
  const recs = decodeNdefFrame(u8);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].recordType, "text");
  assert.equal(recs[0].lang, "en");
  assert.equal(new TextDecoder().decode(recs[0].data), "Hi");
});

test("a URL record reads as the whole URL and writes back unchanged; an absolute URL is the record's type", () => {
  const frame = (tnf, type, payload) => {
    const u8 = new Uint8Array(4 + 2 + 4 + type.length + 4 + 4 + payload.length), dv = new DataView(u8.buffer);
    dv.setUint32(0, 1); dv.setUint16(4, tnf); dv.setUint32(6, type.length); u8.set(type, 10);
    dv.setUint32(14 + type.length, payload.length); u8.set(payload, 18 + type.length);
    return u8;
  };
  const enc = new TextEncoder(), dec = new TextDecoder();
  const read = (...args) => { const [r] = decodeNdefFrame(frame(...args)); return [r.recordType, dec.decode(r.data)]; };
  const U = enc.encode("U");
  assert.deepEqual(read(1, U, [4, ...enc.encode("example.com")]), ["url", "https://example.com"]);
  assert.deepEqual(read(1, U, [0, ...enc.encode("geo:1,2")]), ["url", "geo:1,2"]);
  assert.deepEqual(read(1, U, [0x23, ...enc.encode("sn:1")]), ["url", "urn:nfc:sn:1"]);
  assert.deepEqual(read(1, U, []), ["url", ""]);
  assert.deepEqual(read(3, enc.encode("https://example.com/a"), []), ["absolute-url", "https://example.com/a"]);
  const written = encodeNdefMessage([{ recordType: "url", data: enc.encode("https://example.com") }]);
  assert.equal(dec.decode(written.subarray(5)), "https://example.com"); // flags, type length, payload length, "U", prefix 0
  assert.equal(written[4], 0);
});

for (const mode of ["dev", "release"]) {
  test(`a lith APK probes real NfcAdapter and returns typed HARDWARE_UNAVAILABLE without NFC hardware (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/nfc-main.ts"), appId: APP, name: "E2ENfc", mode });
    try {
      const hasNfc = shell("pm", "has-feature", "android.hardware.nfc").trim() === "true";
      installAndStart(built.apk, APP);
      const res = JSON.parse(waitLog(afterPrefix("nfc "), "nfc"));
      assert.equal(res.available, hasNfc);
      if (!hasNfc) {
        assert.equal(res.openErr, "HARDWARE_UNAVAILABLE");
        assert.equal(res.writeErr, "HARDWARE_UNAVAILABLE");
      }
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}

test("live NFC tag tap & IsoDep transceive", { skip: "NOT RUN: Android emulator AVD lith35 has no NFC hardware (android.hardware.nfc=false)" }, () => {});

test("decodeNdefFrame rejects truncated/OOB frames and encodeNdefMessage rejects >255 type/id lengths", () => {
  // 1) Huge record count in a tiny buffer -> CORRUPT (not RangeError / huge loop).
  const hugeCount = new Uint8Array(8);
  new DataView(hugeCount.buffer).setUint32(0, 1000, false);
  assert.throws(() => decodeNdefFrame(hugeCount), { code: "CORRUPT" });

  // 2) pLen exceeds remaining bytes -> CORRUPT (not silent clamp).
  const badLen = new Uint8Array(4 + 2 + 4 + 4 + 4 + 2);
  const dv = new DataView(badLen.buffer);
  dv.setUint32(0, 1, false); // count = 1
  dv.setUint16(4, 5, false); // TNF_UNKNOWN
  dv.setUint32(6, 0, false); // tLen = 0
  dv.setUint32(10, 0, false); // iLen = 0
  dv.setUint32(14, 99, false); // pLen = 99 > 2 remaining
  assert.throws(() => decodeNdefFrame(badLen), { code: "CORRUPT" });

  // 3) Text record langLen exceeds payload length -> CORRUPT.
  const badLang = new Uint8Array(4 + 2 + 4 + 1 + 4 + 4 + 2);
  const dv2 = new DataView(badLang.buffer);
  dv2.setUint32(0, 1, false);
  dv2.setUint16(4, 1, false); // TNF_WELL_KNOWN
  dv2.setUint32(6, 1, false); badLang[10] = 0x54; // "T"
  dv2.setUint32(11, 0, false);
  dv2.setUint32(15, 2, false); badLang[19] = 10; badLang[20] = 0x65; // langLen=10 > payload(2)-1
  assert.throws(() => decodeNdefFrame(badLang), { code: "CORRUPT" });

  // 4) encodeNdefMessage must reject typeBytes > 255 or idBytes > 255 instead of truncating mod 256.
  assert.throws(
    () => encodeNdefMessage([{ recordType: "mime", mediaType: "text/" + "a".repeat(255), data: new Uint8Array([1]) }]),
    { code: "UNSUPPORTED_OPTION" },
  );
  assert.throws(
    () => encodeNdefMessage([{ recordType: "text", id: "x".repeat(256), lang: "en", data: new Uint8Array([1]) }]),
    { code: "UNSUPPORTED_OPTION" },
  );
});

test("a record type that is not known is refused, not written as one without a type", () => {
  assert.throws(() => encodeNdefMessage([{ recordType: "Sp", data: new Uint8Array(1) }]), { code: "UNSUPPORTED_OPTION" });
  encodeNdefMessage([{ recordType: "unknown", data: new Uint8Array(1) }]);
});
