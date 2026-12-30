import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { EventData, DialogResult } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const presentAddEventDialog: typeof Contract.presentAddEventDialog = host.presentAddEventDialog;
