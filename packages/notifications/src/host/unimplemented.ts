import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const createChannel: typeof Contract.createChannel = reject;
export const show: typeof Contract.show = reject;
export const cancel: typeof Contract.cancel = reject;
export const interactions: typeof Contract.interactions = options => queued(reject, options?.signal);
// iOS has the option too: UNNotificationActionOptions.authenticationRequired.
export const canRequireAuthentication: typeof Contract.canRequireAuthentication = reject;
