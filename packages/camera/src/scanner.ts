import type * as Contract from "./contract.d.ts";
import * as host from "#host/scanner";

export type { Barcode, CameraSession } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/core-types";
export const scan: typeof Contract.scan = host.scan;
