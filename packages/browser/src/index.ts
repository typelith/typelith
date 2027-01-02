import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { BrowserOptions, AuthSessionOptions } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const open: typeof Contract.open = host.open;
export const signIn: typeof Contract.signIn = host.signIn;
