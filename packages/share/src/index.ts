import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { SharePayload, PreparedShare, ShareResult } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const canShare: typeof Contract.canShare = host.canShare;
export const prepare: typeof Contract.prepare = host.prepare;
export const share: typeof Contract.share = host.share;
