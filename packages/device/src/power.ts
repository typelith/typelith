import type * as Contract from "./power/contract.ts";
import * as host from "#host/power";

export type * from "./power/contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const powerStatus: typeof Contract.powerStatus = host.powerStatus;
export const watchPower: typeof Contract.watchPower = host.watchPower;
export const keepAwake: typeof Contract.keepAwake = host.keepAwake;
