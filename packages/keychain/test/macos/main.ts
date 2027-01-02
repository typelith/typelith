import { dlopen } from "lith:ffi";
import { argv, execPath, spawnAsync } from "lith:process";
import { Worker } from "lith:worker";
import { PlatformError, type KeychainOptions } from "@lapisui/keychain";
import { passwords } from "../../src/host/macos.js";
import { defaultService } from "../../src/host/macos-store.js";
import { signing } from "../../src/host/signing/macos.js";
import { biometric } from "../../src/host/biometric/macos.js";
import { existing, interaction, lock, temporary, withoutPrompts } from "./temporary.js";

const deny = { interaction: "deny" } as const;
const { functions: objcRuntime } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { arguments: ["string"], return: "pointer" },
  objc_sync_enter: { arguments: ["pointer"], return: "int32" },
  objc_sync_exit: { arguments: ["pointer"], return: "int32" },
});
const accessLock = objcRuntime.objc_getClass("NSObject");

async function workerAccess(path: string, expected: string, holdLock: boolean): Promise<void> {
  const shared = new SharedArrayBuffer(8);
  const view = new Int32Array(shared);
  if (holdLock && objcRuntime.objc_sync_enter(accessLock) !== 0) throw new Error("objc_sync_enter failed");
  let w: Worker | undefined;
  try {
    w = new Worker(new URL("./lock-worker.ts", import.meta.url), { workerData: { path, shared } });
    const done = new Promise<string>((resolve, reject) => {
      w!.on("message", m => resolve(String(m)));
      w!.on("error", reject);
    });
    if (holdLock) {
      if (Atomics.wait(view, 0, 0, 5000) === "timed-out") throw new Error("worker did not start");
      Atomics.wait(view, 1, 0, 50);
      if (Atomics.load(view, 1) !== 0) throw new Error("second thread did not wait for objc_sync");
      objcRuntime.objc_sync_exit(accessLock);
      holdLock = false;
    }
    const outcome = await done;
    if (outcome !== expected) throw new Error(`worker expected ${expected}, got ${outcome}`);
  } finally {
    if (holdLock) objcRuntime.objc_sync_exit(accessLock);
    await w?.terminate();
  }
}

async function rejects(code: string, call: () => Promise<unknown>): Promise<void> {
  try { await call(); }
  catch (error) {
    if (error instanceof PlatformError && error.code === code) return;
    throw error;
  }
  throw new Error("expected " + code);
}

async function refused(api: ReturnType<typeof passwords>, account: string, opts: KeychainOptions, code: string): Promise<void> {
  await rejects(code, () => api.getPassword(account, opts));
  await rejects(code, () => api.getBytes(account, opts));
  await rejects(code, () => api.setPassword(account, "test", opts));
  await rejects(code, () => api.setBytes(account, Uint8Array.of(1), opts));
  await rejects(code, () => api.remove(account, opts));
}

async function refusals(ref: bigint): Promise<void> {
  const bio = biometric(ref);
  for (const api of [passwords(ref), bio]) {
    await refused(api, "", deny, "UNSUPPORTED_OPTION");
    await refused(api, "a", { ...deny, accessibility: "whenUnlocked" }, "UNSUPPORTED_OPTION");
    await refused(api, "a", { ...deny, accessibility: "whenUnlockedThisDeviceOnly" }, "UNSUPPORTED_OPTION");
  }
  await refused(bio, "a", deny, "PERMISSION_DENIED");
}

async function items(ref: bigint): Promise<void> {
  const api = passwords(ref);
  const opts = { ...deny, service: "service" };
  if (await api.getPassword("a", opts) !== null || await api.getBytes("a", opts) !== null) throw new Error("expected absence");
  await api.setPassword("a", "first", { ...opts, accessibility: "afterFirstUnlock" });
  await api.setPassword("a", "é\0🌙", { ...opts, accessibility: "afterFirstUnlockThisDeviceOnly" });
  if (await api.getPassword("a", opts) !== "é\0🌙") throw new Error("password update");
  if (await api.getPassword("a", deny) !== null || await api.getPassword("b", opts) !== null) throw new Error("names crossed");
  await api.setPassword("a", "", deny);
  if (await api.getPassword("a", { ...deny, service: "probe" }) !== "") throw new Error("default service");
  const source = Uint8Array.of(8, 0, 255, 3);
  try {
    await api.setBytes("b", source.subarray(1), opts);
    const data = await api.getBytes("b", opts);
    try {
      if (data?.toHex() !== "00ff03" || source.toHex() !== "0800ff03") throw new Error("binary item");
    } finally { data?.fill(0); }
  } finally { source.fill(0); }
  await rejects("CORRUPT", () => api.getPassword("b", opts));
  await api.remove("b", opts);
  await api.remove("b", opts);
  if (await api.getBytes("b", opts) !== null || await api.getPassword("a", opts) !== "é\0🌙") throw new Error("delete");
}

async function keys(ref: bigint, path: string): Promise<void> {
  const api = signing(ref);
  if (await api.getKey("key") !== null) throw new Error("unexpected key");
  const create = () => spawnAsync(execPath, ["create", path], { encoding: "utf8" });
  const children = await Promise.all([create(), create()]);
  const key = await api.getKey("key");
  if (!key || key.protection !== "keychain" || key.publicKey[0] !== 4 || key.publicKey.length !== 65)
    throw new Error("missing public point");
  for (const child of children) {
    if (child.status !== 0 || child.stdout.trim() !== key.publicKey.toHex()) throw new Error("creators disagreed");
  }
  if ((await api.createKey("key")).publicKey.toHex() !== key.publicKey.toHex()) throw new Error("key replaced");
  const publicKey = await crypto.subtle.importKey("raw", key.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const message = Uint8Array.of(0, 1, 255);
  const signature = await api.sign("key", message);
  if (signature.length !== 64 || !await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, message))
    throw new Error("signature");
  await api.removeKey("key");
  await api.removeKey("key");
  if (await api.getKey("key") !== null) throw new Error("key deletion");
  await rejects("KEY_INVALIDATED", () => api.sign("key", message));
}

if (argv[2] === "bundle") {
  if (defaultService() !== "org.lapis.test.keychain") throw new Error("bundle identifier");
  console.log("bundle");
} else if (argv[2] === "create") {
  await withoutPrompts(() => existing(argv[3]!, async ref => {
    const key = await signing(ref).createKey("key");
    console.log(key.publicKey.toHex());
  }));
} else {
  await temporary(async (ref, path) => {
    const before = interaction();
    await refusals(ref);
    await items(ref);
    await workerAccess(path, "ok", true);
    await withoutPrompts(() => keys(ref, path));
    lock(ref);
    await refused(passwords(ref), "a", deny, "LOCKED");
    await workerAccess(path, "LOCKED", false);
    await withoutPrompts(async () => {
      const api = signing(ref);
      await rejects("LOCKED", () => api.getKey("key"));
      await rejects("LOCKED", () => api.createKey("key"));
      await rejects("LOCKED", () => api.sign("key", Uint8Array.of(1)));
      await rejects("LOCKED", () => api.removeKey("key"));
    });
    if (interaction() !== before) throw new Error("interaction setting changed");
  });
  console.log("ok");
}
