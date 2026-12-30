import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestPermission: typeof Contract.requestPermission = reject;
export const createChannel: typeof Contract.createChannel = reject;
export const show: typeof Contract.show = reject;
export const cancel: typeof Contract.cancel = reject;
export const interactions: typeof Contract.interactions = reject;
export const canRequireAuthentication: typeof Contract.canRequireAuthentication = reject;
