import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../operations.d.ts";
import type { KeychainOptions } from "../contract.ts";
import { checkItem } from "./desktop.js";
import { passwordOf, withPassword } from "./password.js";
import { defaultService, readSecret, writeSecret, removeSecret, type Item } from "./macos-store.js";

export function passwords(keychain?: bigint, verify?: () => Promise<void>): typeof Contract {
  async function item(account: string, opts?: KeychainOptions): Promise<Item> {
    checkItem(account, opts);
    const service = opts?.service ?? defaultService();
    const interaction = opts?.interaction ?? "allow";
    if (verify) {
      if (interaction === "deny") throw new PlatformError("PERMISSION_DENIED");
      await verify();
    }
    return { account, service: verify ? service + ":biometric" : service, interaction, keychain };
  }

  const getBytes: typeof Contract.getBytes = async (account, opts) => readSecret(await item(account, opts));
  const setBytes: typeof Contract.setBytes = async (account, bytes, opts) => {
    writeSecret(await item(account, opts), bytes, true);
  };
  return {
    getBytes,
    setBytes,
    getPassword: async (account, opts) => passwordOf(await getBytes(account, opts)),
    setPassword: (account, password, opts) => withPassword(password, bytes => setBytes(account, bytes, opts)),
    deleteItem: async (account, opts) => removeSecret(await item(account, opts)),
  };
}

export const { getBytes, getPassword, setBytes, setPassword, deleteItem } = passwords();
