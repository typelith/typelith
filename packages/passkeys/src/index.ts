import type * as Contract from "./contract.ts";
import * as host from "#host";

export type * from "./contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const isPasskeySupported: typeof Contract.isPasskeySupported = host.isPasskeySupported;
export const createPasskey: typeof Contract.createPasskey = host.createPasskey;
export const authenticatePasskey: typeof Contract.authenticatePasskey = host.authenticatePasskey;
