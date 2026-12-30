import type * as Contract from "./contract.d.ts";
import * as host from "#host/recognize";

export type { SpeechPermission, Permissions, RecognitionOptions, Transcript } from "./contract.d.ts";
export { PlatformError, type Feed } from "@lapisui/capability-types";
export const getPermissions: typeof Contract.getPermissions = host.getPermissions;
export const requestPermissions: typeof Contract.requestPermissions = host.requestPermissions;
export const recognize: typeof Contract.recognize = host.recognize;
