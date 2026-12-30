import type * as Contract from "./contract.d.ts";
import * as host from "#host/full";

export type { ContactsPermission, ContactData, Contact } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const requestPermission: typeof Contract.requestPermission = host.requestPermission;
export const listContacts: typeof Contract.listContacts = host.listContacts;
export const createContact: typeof Contract.createContact = host.createContact;
export const updateContact: typeof Contract.updateContact = host.updateContact;
export const deleteContact: typeof Contract.deleteContact = host.deleteContact;
