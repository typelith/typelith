import assert from "node:assert/strict";
import test from "node:test";
import * as api from "@lapisui/keychain/signing";
import * as passwords from "@lapisui/keychain";
import * as apple from "../src/host/signing/unimplemented.ts";
import * as web from "../src/host/signing/web.ts";
import { rawSignature } from "../src/host/signing/der.ts";
import "../../lapis-capability-types/test/support/dbus-shim.mjs";
const { busError } = await import("@typelith/bindgen-dbus/errors");

test("signing has its own entry and preserves platform errors", async () => {
  const names = ["createSigningKey", "deleteSigningKey", "getSigningKey", "sign"];
  assert.equal(api.PlatformError, passwords.PlatformError);
  assert.deepEqual(Object.keys(api).sort(), ["PlatformError", ...names]);
  for (const name of names) {
    assert.equal(name in passwords, false);
    await assert.rejects(api[name]("ssh", new Uint8Array()), { code: "UNSUPPORTED_OS" });
    await assert.rejects(apple[name]("ssh", new Uint8Array()), { code: "NOT_IMPLEMENTED" });
  }
  for (const code of ["LOCKED", "KEY_INVALIDATED", "UNSUPPORTED_OS", "PERMISSION_DENIED"])
    assert.equal(busError(api.PlatformError.fromWire(code, "test")).code, code);
});

const der = (r, s) => Uint8Array.of(48, r.length + s.length + 4, 2, r.length, ...r, 2, s.length, ...s);

test("DER decodes minimal positive integers and required sign padding in either half", () => {
  const large = [0x80, ...Array(31).fill(0xff)];
  const small = [...Array(31).fill(0), 1];
  assert.deepEqual([...rawSignature(der([1], [0, ...large]))], [...small, ...large]);
  assert.deepEqual([...rawSignature(der([0, ...large], [1]))], [...large, ...small]);
  assert.deepEqual([...rawSignature(der([0, 128], [127]))], [...small.slice(0, 31), 128, ...small.slice(0, 31), 127]);
  const full = Array(32).fill(0x7f);
  assert.deepEqual([...rawSignature(der(full, full))], [...full, ...full]);
});

test("DER rejects negative, zero, non-minimal, oversized, truncated and trailing values", () => {
  const valid = der([1], [1]);
  for (const bad of [[], [0], [128], [0, 0], [0, 1], [0, 0, 128], Array(33).fill(1), [0, ...Array(33).fill(255)]]) {
    for (const bytes of [der(bad, [1]), der([1], bad)]) assert.throws(() => rawSignature(bytes), { code: "CORRUPT" });
  }
  for (const bad of [valid.with(0, 49), valid.with(1, 5), valid.with(1, 7), valid.with(2, 4), valid.with(3, 32),
    valid.with(5, 4), valid.with(6, 2), valid.with(6, 129), valid.slice(0, -1), valid.slice(0, 2),
    Uint8Array.of(...valid.with(1, 7), 0), Uint8Array.of(48, 129, 6, ...valid.slice(2)), der([1,2,3,4], [2]).with(3, 7)])
    assert.throws(() => rawSignature(bad), { code: "CORRUPT" });
});

// Minimal IndexedDB scheduling model. Requests run in transaction order, values cross a structured clone boundary.
test("web: concurrent creates, independent public copies, non-extractability, sign, delete", async t => {
  const rows = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  t.after(() => { if (previous) Object.defineProperty(globalThis, "indexedDB", previous); else delete globalThis.indexedDB; });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open() {
    const request = { result: { close() {}, transaction(_, mode) {
      const tx = { objectStore: () => ({
        get(id) {
          const req = {};
          queueMicrotask(() => { req.result = structuredClone(rows.get(id)); req.onsuccess(); tx.oncomplete(); });
          return req;
        },
        add(pair, id) {
          assert.equal(mode, "readwrite");
          assert.equal(rows.has(id), false);
          rows.set(id, structuredClone(pair));
        },
        delete(id) { rows.delete(id); queueMicrotask(() => tx.oncomplete()); },
      }) };
      return tx;
    } } };
    queueMicrotask(() => request.onsuccess());
    return request;
  } } });
  const id = "ssh";
  assert.equal(await web.getSigningKey(id), null);
  const [a, b] = await Promise.all([web.createSigningKey(id), web.createSigningKey(id)]);
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a).sort(), ["protection", "publicKey"]);
  assert.equal(a.protection, "system");
  assert.equal(a.publicKey.length, 65);
  assert.equal(a.publicKey[0], 4);
  a.publicKey.fill(0);
  assert.deepEqual(await web.createSigningKey(id), b);
  const key = rows.get(id).privateKey;
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", key));
  const data = Uint8Array.of(0, 128, 255);
  const sig = await web.sign(id, data);
  assert.equal(sig.length, 64);
  const pub = await crypto.subtle.importKey("raw", b.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, data), true);
  rows.set(id, { publicKey: pub });
  await assert.rejects(web.createSigningKey(id), { code: "KEY_INVALIDATED" });
  await assert.rejects(web.sign(id, data), { code: "KEY_INVALIDATED" });
  await web.deleteSigningKey(id);
  await web.deleteSigningKey(id);
  assert.equal(await web.getSigningKey(id), null);
  await assert.rejects(web.sign(id, data), { code: "KEY_INVALIDATED" });
  delete globalThis.indexedDB;
  await assert.rejects(web.createSigningKey(id), { code: "UNSUPPORTED_OS" });
});
