import type * as Contract from "../../network/contract.ts";
import { PlatformError } from "@lapisui/capability-types";

export const networkStatus: typeof Contract.networkStatus = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const watchNetwork: typeof Contract.watchNetwork = () => { throw new PlatformError("UNSUPPORTED_OS"); };

export const watchDefaultNetwork: typeof Contract.watchDefaultNetwork = () => { throw new PlatformError("UNSUPPORTED_OS"); };
