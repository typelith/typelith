import assert from "node:assert/strict";
import test from "node:test";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import "../../bindgen-android/test-support/jni-shim.mjs";

test("Android distinguishes a locked device, invalidated key and missing provider", async () => {
  const state = { closed: 0, semAcquires: 0, semReleases: 0, lockCloses: 0, tryLockNulls: 0, semFail: false };
  const api = await importWithStubs(new URL("../src/host/signing/android.ts", import.meta.url), {
    "@typelith/bindgen-android/context": `
      const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
      export const application = () => disp({ getNoBackupFilesDir: () => disp() });
      export const systemService = () => disp({ as: () => disp({ isDeviceLocked: () => false }) });`,
    "../../gen/android-signing.gen.js": `
      import { jni } from "lith:ffi";
      const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
      const spki = new Uint8Array(91); spki[26] = 4;
      export const Build = { HARDWARE: "ranchu" }, Build_VERSION = { SDK_INT: 35 };
      export class Context { constructor(o) { this._o = o; } getNoBackupFilesDir() { return this._o.getNoBackupFilesDir(); } close() {} [Symbol.dispose]() {} }
      export class KeyguardManager { constructor(o) { this._o = o; } isDeviceLocked() { return this._o.isDeviceLocked(); } close() {} [Symbol.dispose]() {} }
      export class PrivateKey { constructor(o) { this._o = o; } close() { this._o.close(); } [Symbol.dispose]() { this.close(); } }
      export const LapisHost = {
        async acquireLock() { state.semAcquires++; return state.semFail ? 0 : 1; },
        releaseLock() { state.semReleases++; },
      };
      export const Runnable = { implement: m => disp(m) };
      export const File = { create: () => disp() };
      export const RandomAccessFile = {
        create: () => disp({
          getChannel: () => disp({
            tryLock() {
              if (state.tryLockNulls > 0) { state.tryLockNulls--; return null; }
              return disp({ close_() { state.lockCloses++; } });
            },
          }),
          close_() {},
        }),
      };
      export const ECGenParameterSpec = {}, KeyFactory = {}, KeyGenParameterSpec_Builder = {}, KeyInfo = {}, KeyPairGenerator = {};
      export const KeyStore = {
        getInstance: () => disp({
          load() {},
          containsAlias: () => true,
          getKey: () => disp({ as: () => ({ close() { state.closed++; }, [Symbol.dispose]() { this.close(); } }) }),
          getCertificate: () => disp({ getPublicKey: () => disp({ as: () => disp(), getEncoded: () => spki }) }),
          deleteEntry() {},
        }),
      };
      export const Signature = {
        getInstance: () => disp({
          initSign() {},
          update() {},
          sign() { throw new jni.JavaException(state.error, state.error); },
        }),
      };`,
  }, state);
  for (const [exception, code] of [
    ["android.security.keystore.UserNotAuthenticatedException", "LOCKED"],
    ["android.security.keystore.KeyPermanentlyInvalidatedException", "KEY_INVALIDATED"],
    ["java.security.SignatureException", "KEY_INVALIDATED"],
    ["java.security.NoSuchProviderException", "UNSUPPORTED_OS"],
  ]) {
    state.error = exception;
    await assert.rejects(api.sign("ssh", Uint8Array.of(1)), { code });
  }
  assert.equal(state.closed, 4);
  assert.equal(state.semAcquires, 4);
  assert.equal(state.semReleases, 4);
  assert.equal(state.lockCloses, 4);

  // Contended file lock retries asynchronously and removeKey uses the same lock; semaphore timeout fails cleanly.
  state.tryLockNulls = 2;
  await api.removeKey("ssh");
  assert.equal(state.tryLockNulls, 0);
  assert.equal(state.semReleases, 5);
  assert.equal(state.lockCloses, 5);

  state.semFail = true;
  await assert.rejects(api.removeKey("ssh"), { code: "INTERNAL", message: /timed out/ });
  assert.equal(state.semReleases, 5);
});

test("Linux wipes every PKCS#8 buffer, including failed import and storage", async () => {
  const state = { writes: 0, bytes: null, busy: false, buffers: [] };
  const api = await importWithStubs(new URL("../src/host/signing/linux.ts", import.meta.url), {
    "@typelith/bindgen-dbus/bus": `export const sessionBus = async () => ({});`,
    "@typelith/bindgen-dbus/service": 'export const sandboxId = () => null, programName = () => "app";',
    "../../gen/linux.gen.js": `
      export class DBus {
        async requestName() { if (state.busy) return 4; state.busy = true; return 1; }
        async releaseName() { state.busy = false; }
      }`,
    "../linux.js": `
      export async function readSecret() {
        if (!state.bytes) return null;
        const bytes = state.bytes.slice();
        state.buffers.push(bytes);
        return bytes;
      }
      export async function writeSecret(attrs, interaction, label, bytes, type, replace) {
        state.buffers.push(bytes);
        state.attrs = attrs;
        state.replace = replace;
        if (state.fail) throw new Error("store");
        state.writes++;
        state.bytes = bytes.slice();
      }
      export async function removeSecret() { state.bytes = null; }`,
  }, state);
  const [key, other] = await Promise.all([api.createKey("ssh"), api.createKey("ssh")]);
  assert.deepEqual(key, other);
  assert.deepEqual(Object.keys(key).sort(), ["protection", "publicKey"]);
  assert.equal(key.protection, "keychain");
  assert.equal(state.writes, 1);
  assert.equal(state.replace, false);
  assert.equal(state.attrs.get("xdg:schema"), "org.lapis.keychain.SigningKey");
  assert.equal(state.attrs.has("account"), false);
  const pub = await crypto.subtle.importKey("raw", key.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const msg = Uint8Array.of(0, 1, 255);
  const sig = await api.sign("ssh", msg);
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig, msg));
  state.bytes[0] = 0;
  await assert.rejects(api.createKey("ssh"), { code: "KEY_INVALIDATED" });
  assert.equal(state.writes, 1);
  await api.removeKey("ssh");
  state.fail = true;
  await assert.rejects(api.createKey("ssh"), /store/);
  assert.equal(state.busy, false);
  assert.equal(state.buffers.length, 5);
  for (const buffer of state.buffers) assert.ok(buffer.every(byte => !byte));
});

test("Windows probes both KSPs, preserves the software key, and never requests private export", async () => {
  const state = { keys: new Map(), tpm: false, busy: false, creates: [], freed: [], locked: false, mutexes: new Set() };
  const api = await importWithStubs(new URL("../src/host/signing/windows.ts", import.meta.url), {
    "lith:process": 'export const env = { USERDOMAIN: "PC", USERNAME: "me" };',
    "@typelith/bindgen-windows/win32": `
      export const wide = text => text, executableName = () => "agent";
      export const readPointer = b => BigInt(b[0]), readU32 = (b, i) => new DataView(b.buffer).getUint32(i, true);`,
    "../../gen/windows-signing.gen.js": `
      import assert from "node:assert/strict";
      export const CreateMutexW = (_, owner, name) => { state.mutexes.add(name); return 1n; }, ReleaseMutex = () => {}, WaitForSingleObject = () => 0, CloseHandle = () => {};
      export const OpenInputDesktop = () => state.locked ? 0n : 1n, CloseDesktop = () => {};
      export function NCryptOpenStorageProvider(out, provider) {
        out[0] = provider.includes("Platform") ? 1 : 2;
        // NTE_DEVICE_NOT_READY: there is a TPM and it does not answer now; NTE_DEVICE_NOT_FOUND: there is none
        return out[0] !== 1 ? 0 : state.busy ? 0x80090030 : !state.tpm ? 0x80090035 : 0;
      }
      export function NCryptOpenKey(provider, out, name) {
        assert.equal(name, "agent:lapis.signing:737368");
        if (!state.keys.has(provider)) return 0x80090016 | 0;
        out[0] = state.keys.get(provider);
        return 0;
      }
      export function NCryptCreatePersistedKey(provider, out, algorithm, name, spec, flags) {
        assert.equal(algorithm, "ECDSA_P256");
        assert.equal(flags, 0);
        state.creates.push(provider);
        out[0] = Number(provider) + 10;
        return 0;
      }
      export function NCryptSetProperty(key, property, value) {
        assert.equal(property, "Export Policy");
        assert.deepEqual(value, new Uint8Array(4));
        return 0;
      }
      export function NCryptFinalizeKey(key) { state.keys.set(key - 10n, Number(key)); return 0; }
      export function NCryptExportKey(key, _, type, params, blob, len, size) {
        assert.equal(type, "ECCPUBLICBLOB");
        blob.fill(Number(key));
        new DataView(blob.buffer).setUint32(0, 0x31534345, true);
        new DataView(blob.buffer).setUint32(4, 32, true);
        size[0] = 72;
        return 0;
      }
      export function NCryptSignHash(key, _, digest, n, out, length, size) {
        state.digest = digest;
        size[0] = length;
        return 0;
      }
      export function NCryptFreeObject(h) { state.freed.push(h); }
      export function NCryptDeleteKey(h, flags) { if (flags) return 0x80090009 | 0; state.keys.delete(h - 10n); return 0; }`,
  }, state);
  const first = await api.createKey("ssh");
  assert.equal(first.protection, "system");
  state.tpm = true;
  assert.deepEqual(await api.createKey("ssh"), first);
  assert.deepEqual(state.creates, [2n]);
  const data = Uint8Array.of(4, 5);
  assert.equal((await api.sign("ssh", data)).length, 64);
  assert.deepEqual(state.digest, new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  state.locked = true;
  await assert.rejects(api.sign("ssh", data), { code: "LOCKED" });
  state.locked = false;
  state.freed.length = 0;
  await api.removeKey("ssh");
  assert.ok(!state.freed.includes(12n), "NCryptDeleteKey consumed the handle");
  await api.removeKey("ssh");
  await assert.rejects(api.sign("ssh", data), { code: "KEY_INVALIDATED" });
  assert.equal((await api.createKey("ssh")).protection, "hardware");
  assert.deepEqual(state.creates, [2n, 1n]);
  state.busy = true;
  for (const call of [() => api.removeKey("ssh"), () => api.createKey("ssh"), () => api.sign("ssh", data)]) {
    await assert.rejects(call(), { code: "HARDWARE_UNAVAILABLE" });
  }
  assert.deepEqual(state.creates, [2n, 1n], "no software key in the TPM's place");
  assert.deepEqual([...state.mutexes], ["Global\\org.lapis.keychain.SigningKey.PC.me"], "one per user, over all their sessions");
});

test("Linux keeps each program's secrets apart, and sends one in clear only to a service without DH", async () => {
  const state = { opened: [], refused: null, services: [], closedSessions: 0, plainWiped: [] };
  const api = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "lith:native:secret-service": `
      export function start() {
        return {
          publicKey() { return new Uint8Array(128); },
          finish() { return { encrypt(b) { return { parameters: new ArrayBuffer(16), value: b.slice().buffer }; }, decrypt(_p, v) { return v.slice(); }, close() {} }; },
          close() {},
        };
      }`,
    "@typelith/bindgen-dbus/bus": `export { listen } from ${JSON.stringify(new URL("../../bindgen-dbus/src/bus.ts", import.meta.url).href)}; export const sessionBus = async () => ({});`,
    "@typelith/bindgen-dbus/service": 'export const sandboxId = () => null, programName = () => "myapp";',
    "../gen/linux.gen.js": `
      import { dbus } from "lith:ffi";
      export class Item {}
      export class Prompt {}
      export class DBus {}
      export class Session {
        async close() { state.closedSessions++; }
      }
      export class Service {
        async openSession(algorithm) {
          state.opened.push(algorithm);
          if (algorithm === "dh-ietf1024-sha256-aes128-cbc-pkcs7" && state.refused !== null) throw new dbus.DBusError(state.refused, "no");
          return [algorithm === "plain" ? dbus.variant("s", "") : dbus.variant("ay", new Uint8Array(128)), "/s"];
        }
        async readAlias() { return "/c"; }
      }
      export class Collection {
        async getLocked() { return false; }
        async searchItems(attrs) { state.services.push(attrs.get("service")); return []; }
        async createItem(_props, secret) { state.plainWiped.push(secret[2]); return ["/i", "/"]; }
      }`,
  }, state);
  await api.getPassword("a");
  await api.getPassword("a", { service: "theirs" });
  assert.deepEqual(state.services, ["myapp", "theirs"]);
  for (const call of [() => api.getBytes(""), () => api.setPassword("", "x"), () => api.remove("")]) await assert.rejects(async () => call(), { code: "UNSUPPORTED_OPTION" });
  const before = state.opened.length;
  for (const accessibility of ["whenUnlocked", "whenUnlockedThisDeviceOnly"]) {
    await assert.rejects(api.setPassword("a", "value", { accessibility }), { code: "UNSUPPORTED_OPTION" });
    await assert.rejects(api.getBytes("a", { accessibility }), { code: "UNSUPPORTED_OPTION" });
    await assert.rejects(api.remove("a", { accessibility }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.equal(state.opened.length, before);
  for (const accessibility of ["afterFirstUnlock", "afterFirstUnlockThisDeviceOnly"])
    assert.equal(await api.getBytes("a", { accessibility }), null);
  state.refused = "org.freedesktop.DBus.Error.NotSupported";
  state.opened = [];
  await api.setPassword("a", "secret");
  assert.deepEqual(state.opened, ["dh-ietf1024-sha256-aes128-cbc-pkcs7", "plain"]);
  assert.ok(state.plainWiped.length === 1 && state.plainWiped[0].every(b => b === 0), "plain session buffer is wiped after createItem");
  state.refused = "org.freedesktop.DBus.Error.NoReply";
  state.opened = [];
  await assert.rejects(api.getPassword("a"), { code: "INTERNAL" });
  assert.deepEqual(state.opened, ["dh-ietf1024-sha256-aes128-cbc-pkcs7"]);
  assert.ok(state.closedSessions >= 5);
});
