import type * as Contract from "./contract.ts";
import * as host from "#host/biometric";

// On Windows this is a Hello prompt before reading an ordinary credential: other programs of the user can read the item without it.
export type * from "./contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const getPassword: typeof Contract.getPassword = host.getPassword;
export const getBytes: typeof Contract.getBytes = host.getBytes;
export const setPassword: typeof Contract.setPassword = host.setPassword;
export const setBytes: typeof Contract.setBytes = host.setBytes;
export const deleteItem: typeof Contract.deleteItem = host.deleteItem;
