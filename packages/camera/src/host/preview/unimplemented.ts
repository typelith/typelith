import type * as Contract from "../../preview-contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

export const showPreview: typeof Contract.showPreview = () => { throw new PlatformError("NOT_IMPLEMENTED"); };
