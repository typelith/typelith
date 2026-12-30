import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const microphonePermission: typeof Contract.microphonePermission = reject;
export const record: typeof Contract.record = reject;
export const openPcmStream: typeof Contract.openPcmStream = reject;
