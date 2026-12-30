import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const has: typeof Contract.has = reject;
export const readText: typeof Contract.readText = reject;
export const readHtml: typeof Contract.readHtml = reject;
export const readImagePng: typeof Contract.readImagePng = reject;
export const writeText: typeof Contract.writeText = reject;
export const write: typeof Contract.write = reject;
export const clear: typeof Contract.clear = reject;
