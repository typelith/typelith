import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { NfcTag, NdefRecord, NfcSessionOptions } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const readingAvailable: typeof Contract.readingAvailable = host.readingAvailable;
export const openSession: typeof Contract.openSession = host.openSession;
export const writeNdef: typeof Contract.writeNdef = host.writeNdef;
