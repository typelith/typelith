import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const powerStatus: typeof Contract.powerStatus = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const watchPower: typeof Contract.watchPower = () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const keepAwake: typeof Contract.keepAwake = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };
