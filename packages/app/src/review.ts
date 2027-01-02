import type * as Contract from "./contract.d.ts";
import * as host from "#host/review";

export { PlatformError } from "@lapisui/capability-types";
export const requestReview: typeof Contract.requestReview = host.requestReview;
