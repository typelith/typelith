import type * as Contract from "./contract.d.ts";
import * as host from "#host/full";

export type { ContactsPermission, ContactData, Contact } from "./contract.d.ts";
export { PlatformError, type Permission } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const list: typeof Contract.list = host.list;
export const create: typeof Contract.create = host.create;
export const update: typeof Contract.update = host.update;
export const remove: typeof Contract.remove = host.remove;
