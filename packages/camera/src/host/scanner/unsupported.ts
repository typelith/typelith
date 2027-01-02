import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { return unsupported(); }

export const scan: typeof Contract.scan = (_session, options) => queued<Contract.Barcode>(reject, options?.signal);
