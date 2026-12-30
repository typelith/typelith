import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestPermission: typeof Contract.requestPermission = reject;
export const listContacts: typeof Contract.listContacts = reject;
export const createContact: typeof Contract.createContact = reject;
export const updateContact: typeof Contract.updateContact = reject;
export const deleteContact: typeof Contract.deleteContact = reject;
