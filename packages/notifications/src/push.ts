import type * as Contract from "./contract.d.ts";
import * as host from "#host/push";

export type { PushRegistration } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const register: typeof Contract.register = host.register;
export const unregister: typeof Contract.unregister = host.unregister;
