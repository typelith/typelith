import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { NfcTag, NdefRecord, NfcSessionOptions } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const available: typeof Contract.available = host.available;
export const open: typeof Contract.open = host.open;
export const write: typeof Contract.write = host.write;
