import type * as Contract from "../../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const getPassword: typeof Contract.getPassword = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const getBytes: typeof Contract.getBytes = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const setPassword: typeof Contract.setPassword = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const setBytes: typeof Contract.setBytes = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const deleteItem: typeof Contract.deleteItem = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };
