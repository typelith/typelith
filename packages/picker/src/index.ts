import type * as Contract from "./contract.ts";
import * as host from "#host";

export type * from "./contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const openFile: typeof Contract.openFile = host.openFile;
export const openFiles: typeof Contract.openFiles = host.openFiles;
export const openDirectory: typeof Contract.openDirectory = host.openDirectory;
export const saveFile: typeof Contract.saveFile = host.saveFile;
export const exportFile: typeof Contract.exportFile = host.exportFile;
export const pickMedia: typeof Contract.pickMedia = host.pickMedia;
