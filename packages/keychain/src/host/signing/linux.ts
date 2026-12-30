import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { DBusTransport, SESSION } from "@typelith/bindgen-dbus";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { DBus, installTransport } from "../../gen/linux-signing.gen.js";
import { DBUS_MEMBERS } from "../../gen/linux-signing.dbus.gen.js";
import { readSecret, removeSecret, writeSecret } from "../linux.js";
import type { SigningKey } from "../../signing.ts";

installTransport(new DBusTransport(DBUS_MEMBERS));
const schema = "org.lapis.keychain.SigningKey";
function attrs(id: string): ReadonlyMap<string, string> {
  return new Map([["xdg:schema", schema], ["application", sandboxId() ?? programName()], ["id", encodeURIComponent(id)]]);
}

async function load(id: string) {
  const bytes = await readSecret(attrs(id), "requireUnlocked");
  if (!bytes) return null;
  try {
    const privateKey = await crypto.subtle.importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    // Our Web Crypto writer ends ECPrivateKey with [1] BIT STRING. Only copy the validated public point.
    if (bytes.length !== 138 || bytes.subarray(-70, -64).toHex() !== "a14403420004") throw new PlatformError("KEY_INVALIDATED");
    return { privateKey, publicKey: bytes.slice(-65) };
  } catch { throw new PlatformError("KEY_INVALIDATED"); }
  finally { bytes.fill(0); }
}

export async function getSigningKey(id: string): Promise<SigningKey | null> {
  const key = await load(id);
  return key && { publicKey: key.publicKey, protection: "keychain" };
}

export async function createSigningKey(id: string): Promise<SigningKey> {
  // Secret Service has no insert-if-absent. Only PRIMARY_OWNER (1) enters, even on a shared
  // connection (ALREADY_OWNER = 4). DO_NOT_QUEUE so the daemon cannot grant it between attempts.
  const bus = DBus.proxy(SESSION, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  try {
    const deadline = Date.now() + 30000;
    while (await bus.requestName(schema, 4) !== 1) {
      if (Date.now() >= deadline) throw new PlatformError("INTERNAL", "key creation timed out");
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
    try {
      const found = await getSigningKey(id);
      if (found) return found;
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
      const bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
      try { await writeSecret(attrs(id), "requireUnlocked", "Signing key", bytes, "application/pkcs8", false); }
      finally { bytes.fill(0); }
      return { publicKey, protection: "keychain" };
    } finally { await bus.releaseName(schema); }
  } finally { await bus.close(); }
}

export async function sign(id: string, data: Uint8Array): Promise<Bytes> {
  const message = data.slice();
  const key = await load(id);
  if (!key) throw new PlatformError("KEY_INVALIDATED");
  return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message));
}
export async function deleteSigningKey(id: string): Promise<void> { await removeSecret(attrs(id), "requireUnlocked"); }
