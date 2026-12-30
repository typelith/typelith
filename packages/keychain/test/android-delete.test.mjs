// File.delete() says no with a boolean. The two Android hosts over files in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { PlatformError } from "@lapisui/capability-types";

const state = globalThis.__lithFile = { exists: false, deletes: true, vanishes: false };
const gen = "data:text/javascript," + encodeURIComponent(`
  const state = globalThis.__lithFile;
  export class File {
    static initFileString() { return new File(); }
    exists() { return state.exists; }
    delete_() { if (state.vanishes) { state.exists = false; return false; } if (state.deletes) state.exists = false; return state.deletes; }
    async close() {}
  }
  export const Cipher = {}, Files = {}, FileOutputStream = {}, GCMParameterSpec = {}, KeyGenParameterSpec_Builder = {}, KeyGenerator = {}, KeyStore = {}, KeyInfo = {}, SecretKeyFactory = {},
    LapisHost = {}, LapisBiometric = {}, BiometricManager = {}, Build_VERSION = {}, KeyFactory = {}, SecretKey = {}, CancellationSignal = {}, BiometricPrompt = {}, BiometricPrompt_Builder = {}, BiometricPrompt_CryptoObject = {}, Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback = {};
`);
const bridge = "data:text/javascript," + encodeURIComponent(`
  export const applicationContext = () => ({ getPackageName: () => "app", getNoBackupFilesDir: () => ({ async close() {} }), async close() {} }), bioApplicationContext = applicationContext, bioCurrentActivity = () => undefined;
`);
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/keychain/src/host/")) {
      if (/gen\/android[\w-]*\.gen\.js$/.test(specifier)) return { url: gen, shortCircuit: true };
      if (specifier === "./android-bridge.js") return { url: bridge, shortCircuit: true };
      if (specifier.startsWith(".") && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    }
    return next(specifier, context);
  },
});
const hosts = { main: await import("../src/host/android.ts"), biometric: await import("../src/host/biometric/android.ts") };
hook.deregister();

for (const [name, { deleteItem }] of Object.entries(hosts)) {
  test(`${name}: deleteItem fails while the item is still there, and not when there is none`, async () => {
    Object.assign(state, { exists: true, deletes: false, vanishes: false });
    await assert.rejects(deleteItem("alice"), { code: "INTERNAL" });
    Object.assign(state, { exists: true, deletes: false, vanishes: true });
    await deleteItem("alice"); // another call was first
    Object.assign(state, { exists: true, deletes: true, vanishes: false });
    await deleteItem("alice");
    assert.equal(state.exists, false);
    await deleteItem("alice");
  });
}

import { withEitherKey } from "../src/host/android-map.ts";

test("an item is read whichever of the two keys it is under", () => {
  const code = c => Object.assign(new PlatformError(c));
  /** What each key answers: a value, a code thrown, or no such key. */
  const read = (first, unlocked, other) => withEitherKey(first, u => { const a = u ? unlocked : other; if (a instanceof PlatformError) throw a; return a; });
  assert.equal(read(false, "x", undefined), "x");
  assert.equal(read(false, "x", code("CORRUPT")), "x");
  assert.equal(read(true, undefined, "y"), "y");
  for (const [unlocked, other, expected] of [[undefined, undefined, "KEY_INVALIDATED"], [code("CORRUPT"), undefined, "CORRUPT"], [code("SYSTEM_POLICY"), code("CORRUPT"), "SYSTEM_POLICY"], [code("CORRUPT"), code("CORRUPT"), "CORRUPT"]]) {
    for (const first of [true, false]) assert.throws(() => read(first, unlocked, other), { code: expected });
  }
});
