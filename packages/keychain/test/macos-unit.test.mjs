import test from "node:test";
import assert from "node:assert/strict";
import { PlatformError } from "@lapisui/capability-types";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { application, checkStatus, checkUnlocked, duplicate, missing, verified } from "../src/host/macos-map.ts";
import { passwordOf, withPassword } from "../src/host/password.ts";

test("Security status codes and Touch ID outcomes", () => {
  assert.equal(missing, -25300);
  assert.equal(duplicate, -25299);
  assert.equal(checkStatus(0), undefined);
  for (const state of [0, 2, 4, 6]) assert.throws(() => checkUnlocked(state), { code: "LOCKED" });
  for (const state of [1, 3, 5, 7]) assert.equal(checkUnlocked(state), undefined);
  for (const [status, code] of [[-25308, "LOCKED"], [-128, "USER_CANCELLED"], [-25293, "PERMISSION_DENIED"]]) {
    assert.throws(() => checkStatus(status), error => error instanceof PlatformError && error.code === code && error.cause === undefined);
  }
  assert.throws(() => checkStatus(-25308, "deny"), { code: "PERMISSION_DENIED" });
  for (const interaction of ["allow", "requireUnlocked"])
    assert.throws(() => checkStatus(-25308, interaction), { code: "LOCKED" });
  assert.throws(() => checkStatus(-50), { code: "INTERNAL", message: "-50", cause: "-50" });
  assert.equal(verified("authenticated"), undefined);
  for (const [outcome, code] of [["failed", "PERMISSION_DENIED"], ["locked-out", "PERMISSION_DENIED"], ["cancelled", "USER_CANCELLED"]])
    assert.throws(() => verified(outcome), { code });
  assert.throws(() => verified("unknown"), { code: "INTERNAL" });
  assert.equal(application("org.example", "/dir/program"), "org.example");
  assert.equal(application(undefined, "/dir/program"), "program");
  assert.throws(() => application("", ""), { code: "INTERNAL" });
});

test("only deny suppresses item approval and a lock during lookup still gives LOCKED", async () => {
  const state = { allowed: 1, reads: [], unlocked: 1 };
  const { readSecret } = await importWithStubs(new URL("../src/host/macos-store.ts", import.meta.url), {
    "lith:process": 'export const execPath = "/program";',
    "@lapisui/capability-types/cf": `
      export const constant = x => x, dictionary = () => 1n, set = () => {}, setString = () => {}, setList = () => {}, release = () => {};`,
    "lith:ffi": `
      export const dlopen = () => ({ lib: { getSymbol: () => 1n }, functions: {
        SecKeychainGetUserInteractionAllowed(out) { out[0] = state.allowed; return 0; },
        SecKeychainSetUserInteractionAllowed(value) { state.allowed = value; return 0; },
        SecKeychainGetStatus(ref, out) { out[0] = state.unlocked; return 0; },
        SecItemCopyMatching() {
          state.reads.push(state.allowed);
          if (state.lock) state.unlocked = 0;
          return state.status;
        },
      } });`,
  }, state);
  const read = interaction => readSecret({ service: "s", account: "a", keychain: 1n, interaction });
  state.status = -128;
  assert.throws(() => read("requireUnlocked"), { code: "USER_CANCELLED" });
  state.status = -25308;
  assert.throws(() => read("deny"), { code: "PERMISSION_DENIED" });
  assert.equal(state.allowed, 1);
  state.lock = true;
  assert.throws(() => read("deny"), { code: "LOCKED" });
  assert.equal(state.allowed, 1);
  assert.throws(() => read("requireUnlocked"), { code: "LOCKED" });
  assert.deepEqual(state.reads, [1, 0, 0]);
  state.unlocked = 1;
  state.status = missing;
  assert.throws(() => read("requireUnlocked"), { code: "LOCKED" });
  assert.equal(read("allow"), null);
  assert.deepEqual(state.reads, [1, 0, 0, 1, 1]);
});

test("temporary password bytes are cleared on success and failure", async () => {
  let encoded;
  for (const fail of [false, true]) {
    const write = withPassword("abc", async bytes => {
      encoded = bytes;
      assert.equal(bytes.length, 3);
      if (fail) throw new PlatformError("LOCKED");
    });
    if (fail) await assert.rejects(write, { code: "LOCKED" });
    else await write;
    assert.ok(encoded.every(b => b === 0));
  }
  const invalid = Uint8Array.of(0xff), valid = new TextEncoder().encode("\uFEFFone\0");
  assert.throws(() => passwordOf(invalid), error => error.code === "CORRUPT" && error.cause === undefined);
  assert.equal(passwordOf(valid), "\uFEFFone\0");
  assert.ok(invalid.every(b => b === 0) && valid.every(b => b === 0));
});

const store = `
  export const defaultService = () => "program";
  export function readSecret(item) {
    state.items.push(item);
    if (!state.saved) return null;
    const bytes = state.saved.slice();
    state.buffers.push(bytes);
    return bytes;
  }
  export function writeSecret(item, bytes, replace) {
    state.items.push(item);
    state.buffers.push(bytes);
    if (!replace && state.saved) { state.duplicates++; return false; }
    state.saved = bytes.slice();
    return true;
  }
  export function removeSecret(item) {
    state.items.push(item);
    state.saved?.fill(0);
    state.saved = null;
  }`;

test("Touch ID gates every operation, before access and only after option checks", async () => {
  const state = { calls: 0, items: [], buffers: [], outcome: "authenticated" };
  const host = await importWithStubs(new URL("../src/host/biometric/macos.ts", import.meta.url), {
    "../macos.js": true,
    "./macos-store.js": store,
    "@lapisui/biometrics": `export async function authenticate(options) {
      if (options.policy !== "biometric-only" || !options.reason) throw Error();
      state.calls++;
      if (state.error) throw state.error;
      return state.outcome;
    }`,
  }, state);
  const api = host.biometric(1n);
  for (const call of [
    opts => api.getPassword("a", opts), opts => api.getBytes("a", opts),
    opts => api.setPassword("a", "test", opts), opts => api.setBytes("a", Uint8Array.of(0), opts),
    opts => api.deleteItem("a", opts),
  ]) {
    await assert.rejects(call({ interaction: "deny" }), { code: "PERMISSION_DENIED" });
    for (const accessibility of ["whenUnlocked", "whenUnlockedThisDeviceOnly"])
      await assert.rejects(call({ accessibility }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.equal(state.calls, 0);
  state.outcome = "cancelled";
  await assert.rejects(api.getBytes("a"), { code: "USER_CANCELLED" });
  state.error = new PlatformError("HARDWARE_UNAVAILABLE", "detail");
  await assert.rejects(api.getBytes("a"), e => e === state.error && e.code === "HARDWARE_UNAVAILABLE" && e.cause === "detail");
  state.error = new Error("LocalAuthentication failed");
  await assert.rejects(api.getBytes("a"), e => e instanceof PlatformError && e.code === "INTERNAL" && e.cause === state.error);
  assert.equal(state.items.length, 0);
  state.error = undefined;
  state.outcome = "authenticated";
  await api.setPassword("a", "test", { accessibility: "afterFirstUnlock" });
  assert.equal(await api.getPassword("a", { accessibility: "afterFirstUnlockThisDeviceOnly" }), "test");
  await api.setBytes("a", Uint8Array.of(0));
  assert.equal((await api.getBytes("a"))[0], 0);
  await api.deleteItem("a");
  assert.equal(state.calls, 8);
  assert.equal(state.items.length, 5);
  for (const item of state.items) assert.deepEqual(item, { account: "a", service: "program:biometric", interaction: "allow", keychain: 1n });
});

test("a duplicate signing key is read back and both candidates are wiped", async () => {
  const state = { items: [], buffers: [], duplicates: 0 };
  const host = await importWithStubs(new URL("../src/host/signing/macos.ts", import.meta.url), {
    "../macos-store.js": store,
  }, state);
  const keys = host.signing(2n);
  const [one, two] = await Promise.all([keys.createSigningKey("id"), keys.createSigningKey("id")]);
  assert.equal(state.duplicates, 1);
  assert.deepEqual(one, two);
  assert.deepEqual(await keys.getSigningKey("id"), one);
  assert.equal(one.protection, "keychain");
  state.saved[0] = 0;
  await assert.rejects(keys.createSigningKey("id"), { code: "KEY_INVALIDATED" });
  await keys.deleteSigningKey("id");
  await assert.rejects(keys.sign("id", Uint8Array.of(1)), { code: "KEY_INVALIDATED" });
  for (const item of state.items) {
    assert.equal(item.keychain, 2n);
    assert.equal(item.account, "");
    assert.equal(item.interaction, "requireUnlocked");
  }
  assert.equal(state.buffers.length, 5);
  for (const bytes of state.buffers) assert.ok(bytes.every(b => b === 0));
});
