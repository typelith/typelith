import type * as Contract from "./power/contract.ts";
import * as host from "#host/power";

export type * from "./power/contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const status: typeof Contract.status = host.status;
export const watch: typeof Contract.watch = host.watch;
export const keepAwake: typeof Contract.keepAwake = host.keepAwake;
