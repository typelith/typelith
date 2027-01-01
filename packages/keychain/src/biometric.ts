import type * as Contract from "./contract.ts";
import * as host from "#host/biometric";

// Touch ID on macOS and Hello on Windows gate this entry only. Other clients with access
// to the underlying credential can read it without this prompt.
export type * from "./contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const getPassword: typeof Contract.getPassword = host.getPassword;
export const getBytes: typeof Contract.getBytes = host.getBytes;
export const setPassword: typeof Contract.setPassword = host.setPassword;
export const setBytes: typeof Contract.setBytes = host.setBytes;
export const deleteItem: typeof Contract.deleteItem = host.deleteItem;
