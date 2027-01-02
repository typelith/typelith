import type * as Contract from "./contract.ts";
import * as host from "#host";

export type * from "./contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const available: typeof Contract.available = host.available;
export const create: typeof Contract.create = host.create;
export const authenticate: typeof Contract.authenticate = host.authenticate;
