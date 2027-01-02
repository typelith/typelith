import type * as Contract from "../../network/contract.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
function feed<T>(opts?: { signal?: AbortSignal }): Feed<T> { return latest<T>(reject, opts?.signal); }

export const status: typeof Contract.status = reject;
export const watch: typeof Contract.watch = feed;
export const watchDefault: typeof Contract.watchDefault = feed;
