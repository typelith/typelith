// Both Android keychains with a key store and files in memory. Each item uses its own key, with one prompt for biometric items.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const state = { files: new Map(), keys: new Set(), asked: 0, log: [] };
// A file system whose names are at most 255 bytes.
const stubs = {
  "./android-store.js": true,
  "../android-store.js": true,
  "./android-bridge.js": `
    export const bioCurrentActivity = () => undefined, bioApplicationContext = () => ({ getPackageName: () => "app", getMainExecutor: () => ({ close() {} }), getNoBackupFilesDir: () => ({ path: "", close() {} }) }), applicationContext = bioApplicationContext;`,
  "../gen/android.gen.js": `
    const text = new TextEncoder(), plain = new TextDecoder(), done = { close() {} };
    export class File {
      delete_() { return state.files.delete(this.path); }
      constructor(path) { this.path = path; }
      static init(path) { return new File(path); }
      static initFileString(base, name) { return new File(base.path + "/" + name); }
      mkdirs() {} close() {} toPath() { return this; } getAbsolutePath() { return this.path; }
      exists() { return state.files.has(this.path); }
      renameTo(to) { state.log.push("rename"); state.files.set(to.path, state.files.get(this.path)); return state.files.delete(this.path); }
    }
    const put = (path, bytes) => { if (path.split("/").some(name => name.length > 255)) throw Error("java.io.IOException: File name too long"); state.files.set(path, bytes); };
    export const Files = { write(file, bytes) { put(file.path, bytes); }, readAllBytes: file => state.files.get(file.path) };
    export class FileOutputStream {
      static init(file) { const s = new FileOutputStream(); s.path = file.path; return s; }
      writeByteArray(bytes) { put(this.path, bytes); } close_() {} getFD() { return { sync: () => state.log.push("sync"), close() {} }; } close() {}
    }
    export const KeyStore = { getInstance: () => ({ load() {}, containsAlias: alias => state.keys.has(alias), getKey: alias => ({ alias, close() {} }), deleteEntry(alias) { state.keys.delete(alias); state.gone = undefined; }, close() {} }) };
    export const KeyGenParameterSpec_Builder = { init(alias) { const b = new Proxy({}, { get: (_, method) => method === "close" ? () => {} : method === "build" ? () => ({ alias, close() {} }) : () => b }); return b; } };
    export const KeyGenerator = { getInstanceStringString: () => ({ initAlgorithmParameterSpec(spec) { this.alias = spec.alias; }, generateKey() { if (state.unenrolled) throw Error("java.security.InvalidAlgorithmParameterException: At least one biometric must be enrolled"); state.keys.add(this.alias); }, close() {} }) };
    export const GCMParameterSpec = { init: () => done };
    export const Cipher = { getInstance: () => ({ close() {}, get handle() { return this; }, updateAAD(aad) { this.slot = plain.decode(aad); }, getIV: () => new Uint8Array(12),
      init(mode, key) { if (state.gone === key.alias) throw Error("android.security.keystore.KeyPermanentlyInvalidatedException"); this.key = key.alias; }, initIntKeyAlgorithmParameterSpec(mode, key) { this.open = key.alias; },
      doFinalByteArray(bytes) {
        if (this.key) return text.encode([this.key, this.slot, plain.decode(bytes)].join("|"));
        const [key, slot, value] = plain.decode(bytes).split("|");
        if (key !== this.open || slot !== this.slot) throw Error("javax.crypto.AEADBadTagException");
        return text.encode(value);
      } }) };
`,
  "../../gen/android-biometric.gen.js": `
    export class Cipher { constructor(handle) { this.handle = handle; } }
    export const BiometricPrompt_CryptoObject = { init: cipher => ({ cipher, close() {} }) }, CancellationSignal = { init: () => ({ close() {} }) };
    export const Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback = { from: (failed, help, succeeded) => ({ failed, succeeded, close() {} }) };
    export const BiometricPrompt_Builder = { init: () => ({ setTitle() {}, setNegativeButton() {}, close() {}, build: () => ({ close() {},
      authenticateCryptoObjectCancellationSignalExecutorAuthenticationCallback(crypto, cancel, executor, callback) { state.asked++; queueMicrotask(() => state.error === undefined ? callback.succeeded({ close() {} }) : callback.failed(state.error)); } }) }) };`,
};
const { setPassword, getPassword } = await importWithStubs(new URL("../src/host/biometric/android.ts", import.meta.url), stubs, state);

test("ordinary items remember their key when the other key is the only one left", async () => {
  const store = { files: new Map(), keys: new Set(), log: [] };
  const host = await importWithStubs(new URL("../src/host/android.ts", import.meta.url), stubs, store);
  await host.setPassword("a", "always");
  const [first] = store.keys;
  await host.setPassword("u", "unlocked", { accessibility: "whenUnlocked" });
  assert.equal(store.keys.size, 2);
  assert.equal(await host.getPassword("u"), "unlocked");
  store.keys.delete(first);
  await assert.rejects(host.getPassword("a"), { code: "KEY_INVALIDATED" });
  for (const bytes of store.files.values()) bytes[0] = 1;
  assert.equal(await host.getPassword("u"), "unlocked", "legacy fallback");
});

/** Items as the version before android-store.ts left them, spelled out: installed applications have such. */
const legacy = (root, alias, version) => {
  const text = `${alias}|lith.keychain\0legacy\0acct|a secret`;
  return [`/${root}/6c6567616379/61636374`, Buffer.concat([Buffer.from([version, 12]), Buffer.alloc(12), Buffer.from(text)])];
};
for (const [entry, root, prefix, unlocked] of [["android.ts", "lith-keychain", "lith.keychain.default.", "lith.keychain.unlocked."], ["biometric/android.ts", "lith-keychain-bio", "lith.keychain.bio.v1.a.", "lith.keychain.bio.v1.u."]]) {
  test(`${entry}: the items of an installed application are found, read and deleted`, async () => {
    for (const [version, alias] of [[1, prefix], [3, prefix], [2, unlocked]]) {
      const key = alias + "6c6567616379", store = { files: new Map([legacy(root, key, version)]), keys: new Set([key]), log: [], asked: 0 };
      const host = await importWithStubs(new URL("../src/host/" + entry, import.meta.url), stubs, store);
      assert.equal(await host.getPassword("acct", { service: "legacy" }), "a secret");
      await host.setPassword("acct", "another", { service: "legacy", accessibility: version === 2 ? "whenUnlocked" : undefined });
      assert.deepEqual([...store.keys], [key], "under the same key");
      assert.deepEqual([...store.files].map(([path, bytes]) => [path, Buffer.from(bytes).toString("latin1")]),
        [[`/${root}/6c6567616379/61636374`, String.fromCharCode(version === 2 ? 2 : 3, 12) + "\0".repeat(12) + `${key}|lith.keychain\0legacy\0acct|another`]]);
      await host.deleteItem("acct", { service: "legacy" });
      assert.equal(store.files.size, 0);
    }
  });
}

test("an item is read with the key it is under, whatever the caller asks for, and one prompt", async () => {
  await setPassword("a", "always");
  await setPassword("u", "unlocked", { accessibility: "whenUnlocked" });
  assert.equal(state.keys.size, 2);
  state.asked = 0;
  for (const options of [undefined, { accessibility: "whenUnlocked" }]) {
    assert.equal(await getPassword("a", options), "always");
    assert.equal(await getPassword("u", options), "unlocked");
  }
  assert.equal(state.asked, 4);
});

test("an item of an earlier version, which does not name its key, is read with the one asked for, or the only one there", async () => {
  for (const bytes of state.files.values()) bytes[0] = 1;
  assert.equal(await getPassword("u", { accessibility: "whenUnlocked" }), "unlocked");
  await assert.rejects(getPassword("u"), { code: "CORRUPT" });
  for (const key of state.keys) if (key.includes(".a.")) state.keys.delete(key);
  assert.equal(await getPassword("u"), "unlocked");
});

test("a write after the key is gone for good makes a new one", async () => {
  await setPassword("a", "before", { service: "again" });
  state.gone = [...state.keys].find(key => key.endsWith(Buffer.from("again").toString("hex")));
  await setPassword("a", "after", { service: "again" });
  assert.equal(await getPassword("a", { service: "again" }), "after");
});

test("names longer than a file name may be, and each write on the disk before it takes the item's place", async () => {
  for (const account of ["x".repeat(126), "x".repeat(400), "x".repeat(100)]) {
    state.log = [];
    await setPassword(account, account, { service: "s".repeat(200) });
    assert.deepEqual(state.log, ["sync", "rename"]);
    assert.equal(await getPassword(account, { service: "s".repeat(200) }), account);
  }
});

test("what the platform refuses is told apart", async () => {
  state.unenrolled = true;
  await assert.rejects(setPassword("a", "x", { service: "none" }), { code: "HARDWARE_UNAVAILABLE" });
  state.unenrolled = false;
  for (const [error, code] of [[1, "HARDWARE_UNAVAILABLE"], [3, "USER_CANCELLED"]]) {
    state.error = error;
    await assert.rejects(setPassword("a", "x"), { code });
  }
  state.error = undefined;
  await assert.rejects(setPassword("", "x"), { code: "UNSUPPORTED_OPTION" });
});
