// @lapisui/clipboard on Android: end to end on the emulator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterPrefix, apiLevel, buildApk, installAndStart, shell, skipReason, stopApp, waitLog } from "../../bindgen-android/test-support/e2e.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "dev.typelith.e2eclipboard";
const skip = skipReason();

/** The ClipboardService answer to the shell (IClipboard.hasPrimaryClip / getPrimaryClipDescription), decoded from `service call`. */
function platformClip() {
  // The service answers a caller only as the package it names: after `adb root` the shell is uid 0, which is not com.android.shell.
  const asShell = shell("id", "-u").trim() === "0" ? ["su", "2000"] : [];
  const call = (code) => shell(...asShell, "service", "call", "clipboard", String(code), "s16", "com.android.shell", "s16", "null", "i32", "0", "i32", "0");
  const decode = (out) => {
    const words = [...out.matchAll(/\b[0-9a-f]{8}\b/g)].map(m => Buffer.from(m[0], "hex").readUInt32BE(0));
    const bytes = Buffer.alloc(words.length * 4);
    words.forEach((w, i) => bytes.writeUInt32LE(w, i * 4));
    return bytes;
  };
  const has = decode(call(5));
  const description = decode(call(4));
  const holds = (text) => description.includes(Buffer.from(text, "utf16le")) || description.includes(Buffer.from(text, "utf8"));
  return { has: has.readUInt32LE(4) === 1, mimes: ["text/plain", "text/html", "text/uri-list", "image/png"].filter(holds), label: holds("lith") };
}

for (const mode of ["dev", "release"]) {
  test(`a lith APK drives @lapisui/clipboard (including imagePng via LapisFileProvider) on Android ClipboardService (${mode})`, { skip }, async () => {
    const built = await buildApk({ pkgDir: PKG, mainTs: join(PKG, "test/android/clipboard-main.ts"), appId: APP, name: "E2EClipboard", mode });
    try {
      installAndStart(built.apk, APP);
      const step = (n) => JSON.parse(waitLog(afterPrefix(`step ${n} `), `step ${n}`));
      const none = JSON.stringify({ text: false, html: false, image: false, url: false });
      assert.deepEqual(step(0), { sensitive: false, localOnly: false, expiresInMs: null }, "a write as the first clipboard call");
      const s1 = step(1);
      assert.deepEqual([s1.has, s1.text, s1.html], [none, "", null]);
      assert.equal(platformClip().has, false, "ClipboardService: nothing on the clipboard after clear()");

      const s2 = step(2);
      assert.deepEqual(s2.receipt, { sensitive: false, localOnly: false, expiresInMs: null });
      assert.equal(s2.has, JSON.stringify({ text: true, html: false, image: false, url: false }));
      assert.equal(s2.text, "héllo lith ✓", "the exact text round-trips through ClipboardService");
      const p2 = platformClip();
      assert.deepEqual([p2.has, p2.mimes], [true, ["text/plain"]], "ClipboardService: one text/plain clip");
      assert.ok(p2.label, "the clip's label");

      const s3 = step(3);
      assert.equal(s3.has, JSON.stringify({ text: true, html: true, image: false, url: false }));
      assert.deepEqual([s3.text, s3.html], ["plain part", "<b>bold</b> part"]);
      assert.deepEqual(platformClip().mimes, ["text/html"]);

      const s4 = step(4);
      assert.equal(s4.has, JSON.stringify({ text: false, html: false, image: false, url: true }));
      assert.deepEqual(platformClip().mimes, ["text/uri-list"]);

      const s5 = step(5);
      if (apiLevel >= 33) assert.deepEqual(s5, { sensitive: { sensitive: true, localOnly: false, expiresInMs: null }, text: "s3cr3t" });
      assert.equal(platformClip().has, true);

      const s6 = step(6);
      assert.deepEqual(s6, { localOnly: "UNSUPPORTED_OPTION", expires: "UNSUPPORTED_OPTION", emptyImage: "UNSUPPORTED_OPTION", empty: "UNSUPPORTED_OPTION", noImage: null, stillSensitive: "s3cr3t" },
        "unsupported options are typed errors that leave the clipboard untouched");

      const s7 = step(7);
      assert.deepEqual(s7.receipt, { sensitive: false, localOnly: false, expiresInMs: null });
      assert.equal(s7.has, JSON.stringify({ text: false, html: false, image: true, url: false }));
      assert.equal(s7.len, 69);
      assert.equal(s7.exact, true, "the exact 69-byte PNG round-trips through ClipboardService + LapisFileProvider");
      assert.deepEqual(platformClip().mimes, ["image/png"], "ClipboardService reports image/png from LapisFileProvider.getType/getStreamTypes");

      const s8 = step(8);
      assert.deepEqual([s8.has, s8.text, s8.img], [none, "", null]);
      assert.equal(platformClip().has, false, "ClipboardService: cleared");
      assert.equal(step(9), "a & b!", "HTML written alone also has a text, its entities read");
      waitLog(ls => ls.includes("done") || undefined, "done");
    } finally {
      stopApp(APP);
      built.cleanup();
    }
  });
}
