import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { ClipboardWriteOptions, ClipboardContent, ClipboardReceipt } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const has: typeof Contract.has = host.has;
export const readText: typeof Contract.readText = host.readText;
export const readHtml: typeof Contract.readHtml = host.readHtml;
export const readImagePng: typeof Contract.readImagePng = host.readImagePng;
export const writeText: typeof Contract.writeText = host.writeText;
export const write: typeof Contract.write = host.write;
export const clear: typeof Contract.clear = host.clear;
