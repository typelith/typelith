import type { Bytes } from "@lapisui/capability-types";
import type { KeychainOptions } from "./contract.ts";

/** An empty account is refused with UNSUPPORTED_OPTION by every function here, on every platform that has a keychain. */
export declare function getPassword(account: string, opts?: KeychainOptions): Promise<string | null>;
export declare function getBytes(account: string, opts?: KeychainOptions): Promise<Bytes | null>;
export declare function setPassword(account: string, password: string, opts?: KeychainOptions): Promise<void>;
export declare function setBytes(account: string, bytes: Uint8Array, opts?: KeychainOptions): Promise<void>;
export declare function deleteItem(account: string, opts?: KeychainOptions): Promise<void>;
