// File.delete() says no with a boolean. The two Android hosts over files in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import "../../bindgen-android/test-support/jni-shim.mjs";
import { PlatformError } from "@lapisui/capability-types";

const state = globalThis.__lithFile = { exists: false, deletes: true, vanishes: false };
const gen = "data:text/javascript," + encodeURIComponent(`
  const state = globalThis.__lithFile;
  export class Context {
    constructor(inner) { this._inner = inner; }
    getPackageName() { return "app"; }
    getNoBackupFilesDir() { return { close() {}, [Symbol.dispose]() {} }; }
    getMainExecutor() { return { close() {}, [Symbol.dispose]() {} }; }
    close() {} [Symbol.dispose]() {}
  }
  export class File {
    static createFileString() { return new File(); }
    exists() { return state.exists; }
    delete_() { if (state.vanishes) { state.exists = false; return false; } if (state.deletes) state.exists = false; return state.deletes; }
    close() {} [Symbol.dispose]() {}
  }
  export const Cipher = {}, Files = {}, FileOutputStream = {}, GCMParameterSpec = {}, KeyGenParameterSpec_Builder = {}, KeyGenerator = {}, KeyStore = {},
    CancellationSignal = {}, BiometricPrompt = {}, BiometricPrompt_Builder = {}, BiometricPrompt_CryptoObject = {}, DialogInterface_OnClickListener = {};
`);
const ctxStub = "data:text/javascript," + encodeURIComponent(`
  export const application = () => ({}), activity = () => null;
`);
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes("/keychain/src/host/")) {
      if (/gen\/android[\w-]*\.gen\.js$/.test(specifier)) return { url: gen, shortCircuit: true };
      if (specifier === "@typelith/bindgen-android/context") return { url: ctxStub, shortCircuit: true };
      if (specifier.startsWith(".") && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    }
    return next(specifier, context);
  },
});
const hosts = { main: await import("../src/host/android.ts"), biometric: await import("../src/host/biometric/android.ts") };
hook.deregister();

for (const [name, { remove }] of Object.entries(hosts)) {
  test(`${name}: remove fails while the item is still there, and not when there is none`, async () => {
    Object.assign(state, { exists: true, deletes: false, vanishes: false });
    await assert.rejects(remove("alice"), { code: "INTERNAL" });
    Object.assign(state, { exists: true, deletes: false, vanishes: true });
    await remove("alice"); // another call was first
    Object.assign(state, { exists: true, deletes: true, vanishes: false });
    await remove("alice");
    assert.equal(state.exists, false);
    await remove("alice");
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
