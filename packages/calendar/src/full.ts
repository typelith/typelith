import type * as Contract from "./contract.d.ts";
import * as host from "#host/full";

export type { CalendarPermission, CalendarEvent } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const requestPermission: typeof Contract.requestPermission = host.requestPermission;
export const listEvents: typeof Contract.listEvents = host.listEvents;
export const createEvent: typeof Contract.createEvent = host.createEvent;
export const updateEvent: typeof Contract.updateEvent = host.updateEvent;
export const deleteEvent: typeof Contract.deleteEvent = host.deleteEvent;
