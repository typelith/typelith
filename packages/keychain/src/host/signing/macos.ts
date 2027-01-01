import { defaultService, readSecret, writeSecret, removeSecret, type Item } from "../macos-store.js";
import { signer } from "./keychain.js";

export function signing(keychain?: bigint) {
  function item(id: string): Item {
    // The password entries refuse an empty account, so no caller-supplied service can expose PKCS#8.
    const app = defaultService();
    const service = "org.lapis.keychain.SigningKey:" + app.length + ":" + app + ":" + new TextEncoder().encode(id).toHex();
    return { service, account: "", interaction: "requireUnlocked", keychain };
  }
  return signer({
    readSecret: async id => readSecret(item(id)),
    writeSecret: async (id, bytes) => writeSecret(item(id), bytes, false),
    removeSecret: async id => removeSecret(item(id)),
  });
}

export const { createSigningKey, getSigningKey, sign, deleteSigningKey } = signing();
