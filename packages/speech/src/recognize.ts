import type * as Contract from "./contract.d.ts";
import * as host from "#host/recognize";

export type { SpeechPermission, Permissions, RecognitionOptions, Transcript } from "./contract.d.ts";
export { PlatformError, type Feed, type Permission } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const recognize: typeof Contract.recognize = host.recognize;
