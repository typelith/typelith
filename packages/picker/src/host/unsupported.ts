import type * as Contract from "../contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const openFile: typeof Contract.openFile = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const openFiles: typeof Contract.openFiles = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const openDirectory: typeof Contract.openDirectory = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const saveFile: typeof Contract.saveFile = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const exportFile: typeof Contract.exportFile = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const pickMedia: typeof Contract.pickMedia = async () => { throw new PlatformError("UNSUPPORTED_OS"); };
