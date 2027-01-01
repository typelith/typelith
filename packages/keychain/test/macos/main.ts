import { argv, execPath, spawnAsync } from "lith:process";
import { PlatformError, type KeychainOptions } from "@lapisui/keychain";
import { passwords } from "../../src/host/macos.js";
import { defaultService } from "../../src/host/macos-store.js";
import { signing } from "../../src/host/signing/macos.js";
import { biometric } from "../../src/host/biometric/macos.js";
import { existing, interaction, lock, temporary, withoutPrompts } from "./temporary.js";

const deny = { interaction: "deny" } as const;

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
  await rejects(code, () => api.deleteItem(account, opts));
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
  await api.deleteItem("b", opts);
  await api.deleteItem("b", opts);
  if (await api.getBytes("b", opts) !== null || await api.getPassword("a", opts) !== "é\0🌙") throw new Error("delete");
}

async function keys(ref: bigint, path: string): Promise<void> {
  const api = signing(ref);
  if (await api.getSigningKey("key") !== null) throw new Error("unexpected key");
  const create = () => spawnAsync(execPath, ["create", path], { encoding: "utf8" });
  const children = await Promise.all([create(), create()]);
  const key = await api.getSigningKey("key");
  if (!key || key.protection !== "keychain" || key.publicKey[0] !== 4 || key.publicKey.length !== 65)
    throw new Error("missing public point");
  for (const child of children) {
    if (child.status !== 0 || child.stdout.trim() !== key.publicKey.toHex()) throw new Error("creators disagreed");
  }
  if ((await api.createSigningKey("key")).publicKey.toHex() !== key.publicKey.toHex()) throw new Error("key replaced");
  const publicKey = await crypto.subtle.importKey("raw", key.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const message = Uint8Array.of(0, 1, 255);
  const signature = await api.sign("key", message);
  if (signature.length !== 64 || !await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, message))
    throw new Error("signature");
  await api.deleteSigningKey("key");
  await api.deleteSigningKey("key");
  if (await api.getSigningKey("key") !== null) throw new Error("key deletion");
  await rejects("KEY_INVALIDATED", () => api.sign("key", message));
}

if (argv[2] === "bundle") {
  if (defaultService() !== "org.lapis.test.keychain") throw new Error("bundle identifier");
  console.log("bundle");
} else if (argv[2] === "create") {
  await withoutPrompts(() => existing(argv[3]!, async ref => {
    const key = await signing(ref).createSigningKey("key");
    console.log(key.publicKey.toHex());
  }));
} else {
  await temporary(async (ref, path) => {
    const before = interaction();
    await refusals(ref);
    await items(ref);
    await withoutPrompts(() => keys(ref, path));
    lock(ref);
    await refused(passwords(ref), "a", deny, "LOCKED");
    await withoutPrompts(async () => {
      const api = signing(ref);
      await rejects("LOCKED", () => api.getSigningKey("key"));
      await rejects("LOCKED", () => api.createSigningKey("key"));
      await rejects("LOCKED", () => api.sign("key", Uint8Array.of(1)));
      await rejects("LOCKED", () => api.deleteSigningKey("key"));
    });
    if (interaction() !== before) throw new Error("interaction setting changed");
  });
  console.log("ok");
}
