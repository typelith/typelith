import type * as Contract from "../../preview-contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

export const show: typeof Contract.show = () => { throw new PlatformError("NOT_IMPLEMENTED"); };
