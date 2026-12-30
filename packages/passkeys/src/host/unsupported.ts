import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const isPasskeySupported: typeof Contract.isPasskeySupported = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const createPasskey: typeof Contract.createPasskey = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const authenticatePasskey: typeof Contract.authenticatePasskey = async () => { throw new PlatformError("UNSUPPORTED_OS"); };
