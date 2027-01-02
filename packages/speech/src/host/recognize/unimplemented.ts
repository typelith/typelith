import type * as Contract from "../../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const recognize: typeof Contract.recognize = opts => queued<Contract.Transcript>(reject, opts?.signal);
