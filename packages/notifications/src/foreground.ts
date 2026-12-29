import type * as Contract from "./contract.d.ts";
import * as host from "#host/foreground";

export type { ForegroundEnd, ForegroundOptions, ForegroundService, Notice } from "./contract.d.ts";
export { PlatformError, type Lease } from "@lapisui/core-types";
export const startForeground: typeof Contract.startForeground = host.startForeground;
