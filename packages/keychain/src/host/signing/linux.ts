import { dbus } from "lith:ffi";
import { PlatformError } from "@lapisui/capability-types";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { busError } from "@typelith/bindgen-dbus/errors";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { DBus } from "../../gen/linux.gen.js";
import { readSecret, removeSecret, writeSecret } from "../linux.js";
import { signer } from "./keychain.js";
import type { SigningKey } from "../../signing.ts";

const schema = "org.lapis.keychain.SigningKey";
function attrs(id: string): ReadonlyMap<string, string> {
  return new Map([["xdg:schema", schema], ["application", sandboxId() ?? programName()], ["id", encodeURIComponent(id)]]);
}

const keys = signer({
  readSecret: id => readSecret(attrs(id), "requireUnlocked"),
  async writeSecret(id, bytes) {
    await writeSecret(attrs(id), "requireUnlocked", "Signing key", bytes, "application/pkcs8", false);
    return true;
  },
  removeSecret: id => removeSecret(attrs(id), "requireUnlocked"),
});
export const { getSigningKey, sign, deleteSigningKey } = keys;

export async function createSigningKey(id: string): Promise<SigningKey> {
  // Secret Service has no insert-if-absent. Only PRIMARY_OWNER (1) enters, even on a shared
  // connection (ALREADY_OWNER = 4). DO_NOT_QUEUE so the daemon cannot grant it between attempts.
  let daemon: DBus;
  try {
    daemon = new DBus(await sessionBus(), "org.freedesktop.DBus", "/org/freedesktop/DBus");
    const deadline = Date.now() + 30000;
    while (await daemon.requestName(schema, 4) !== 1) {
      if (Date.now() >= deadline) throw new PlatformError("INTERNAL", "key creation timed out");
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
  } catch (error) {
    if (error instanceof dbus.DBusError) throw busError(error);
    throw error;
  }
  try {
    return await keys.createSigningKey(id);
  } finally { await daemon.releaseName(schema).catch(() => undefined); }
}
