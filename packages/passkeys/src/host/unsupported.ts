import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const available: typeof Contract.available = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const create: typeof Contract.create = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const authenticate: typeof Contract.authenticate = async () => { throw new PlatformError("UNSUPPORTED_OS"); };
