import type * as Contract from "../contract.d.ts";
import { unsupported, type Feed } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { return unsupported(); }

export const scan: typeof Contract.scan = opts => queued<Contract.Device>(reject, opts?.signal);
