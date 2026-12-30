import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestPermission: typeof Contract.requestPermission = reject;
export const listEvents: typeof Contract.listEvents = reject;
export const createEvent: typeof Contract.createEvent = reject;
export const updateEvent: typeof Contract.updateEvent = reject;
export const deleteEvent: typeof Contract.deleteEvent = reject;
