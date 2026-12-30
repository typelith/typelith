import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestPermission: typeof Contract.requestPermission = reject;
export const createChannel: typeof Contract.createChannel = reject;
export const show: typeof Contract.show = reject;
export const cancel: typeof Contract.cancel = reject;
export const interactions: typeof Contract.interactions = reject;
// iOS has the option too: UNNotificationActionOptions.authenticationRequired.
export const canRequireAuthentication: typeof Contract.canRequireAuthentication = reject;
