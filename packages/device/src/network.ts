import type * as Contract from "./network/contract.ts";
import * as host from "#host/network";

export type * from "./network/contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const status: typeof Contract.status = host.status;
export const watch: typeof Contract.watch = host.watch;
export const watchDefault: typeof Contract.watchDefault = host.watchDefault;
