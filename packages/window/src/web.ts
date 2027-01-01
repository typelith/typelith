import type * as Contract from "./contract-web.d.ts";
import * as host from "#host/web";

export type { WindowKind, WindowOptions } from "./contract-web.d.ts";
export type { AppWindow } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const openWindow: typeof Contract.openWindow = host.openWindow;
