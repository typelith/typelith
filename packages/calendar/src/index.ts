import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { EventData } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const addEvent: typeof Contract.addEvent = host.addEvent;
