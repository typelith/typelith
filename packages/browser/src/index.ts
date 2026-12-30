import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { BrowserOptions, AuthSessionOptions, AuthSessionResult } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const openInApp: typeof Contract.openInApp = host.openInApp;
export const openAuthSession: typeof Contract.openAuthSession = host.openAuthSession;
