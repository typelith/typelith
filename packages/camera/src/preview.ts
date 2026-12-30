import type * as Contract from "./preview-contract.d.ts";
import * as host from "#host/preview";

export type { CameraSession } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const showPreview: typeof Contract.showPreview = host.showPreview;
