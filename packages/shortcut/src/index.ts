import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type * from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const registerShortcut: typeof Contract.registerShortcut = host.registerShortcut;
