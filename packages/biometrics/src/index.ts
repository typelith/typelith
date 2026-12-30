import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { BiometricStatus, BiometricOutcome, Challenge } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const status: typeof Contract.status = host.status;
export const authenticate: typeof Contract.authenticate = host.authenticate;
