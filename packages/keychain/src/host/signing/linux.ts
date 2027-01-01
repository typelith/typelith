import { PlatformError } from "@lapisui/capability-types";
import { DBusTransport, SESSION } from "@typelith/bindgen-dbus";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { DBus, installTransport } from "../../gen/linux-signing.gen.js";
import { DBUS_MEMBERS } from "../../gen/linux-signing.dbus.gen.js";
import { readSecret, removeSecret, writeSecret } from "../linux.js";
import { signer } from "./keychain.js";
import type { SigningKey } from "../../signing.ts";

installTransport(new DBusTransport(DBUS_MEMBERS));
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
  const bus = DBus.proxy(SESSION, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  try {
    const deadline = Date.now() + 30000;
    while (await bus.requestName(schema, 4) !== 1) {
      if (Date.now() >= deadline) throw new PlatformError("INTERNAL", "key creation timed out");
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
    try {
      return await keys.createSigningKey(id);
    } finally { await bus.releaseName(schema); }
  } finally { await bus.close(); }
}
