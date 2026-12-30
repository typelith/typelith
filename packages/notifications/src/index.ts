import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { NotificationPermission, Channel, Notice, Interaction, InteractionOptions } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed, type UserAction } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const requestPermission: typeof Contract.requestPermission = host.requestPermission;
export const createChannel: typeof Contract.createChannel = host.createChannel;
export const show: typeof Contract.show = host.show;
export const cancel: typeof Contract.cancel = host.cancel;
export const interactions: typeof Contract.interactions = host.interactions;
export const canRequireAuthentication: typeof Contract.canRequireAuthentication = host.canRequireAuthentication;
