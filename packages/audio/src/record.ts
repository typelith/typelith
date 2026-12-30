import type * as Contract from "./contract.d.ts";
import * as host from "#host/record";

export type { Recorder, PcmStream } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const microphonePermission: typeof Contract.microphonePermission = host.microphonePermission;
export const record: typeof Contract.record = host.record;
export const openPcmStream: typeof Contract.openPcmStream = host.openPcmStream;
