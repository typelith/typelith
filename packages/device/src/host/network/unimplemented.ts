import type * as Contract from "../../network/contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const networkStatus: typeof Contract.networkStatus = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const watchNetwork: typeof Contract.watchNetwork = () => { throw new PlatformError("NOT_IMPLEMENTED"); };

export const watchDefaultNetwork: typeof Contract.watchDefaultNetwork = () => { throw new PlatformError("NOT_IMPLEMENTED"); };
