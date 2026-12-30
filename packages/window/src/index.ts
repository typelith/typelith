import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type * from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed, type UserAction } from "@lapisui/capability-types";
export const currentWindow: typeof Contract.currentWindow = host.currentWindow;
export const openWindow: typeof Contract.openWindow = host.openWindow;
export const asDesktopWindow: typeof Contract.asDesktopWindow = host.asDesktopWindow;
