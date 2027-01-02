import type * as Contract from "./contract.d.ts";
import * as host from "#host/completion";

export { PlatformError, type Lease } from "@lapisui/capability-types";
export const begin: typeof Contract.begin = host.begin;
