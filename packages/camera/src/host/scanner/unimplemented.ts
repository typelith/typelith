import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const scan: typeof Contract.scan = (_session, options) => queued<Contract.Barcode>(reject, options?.signal);
