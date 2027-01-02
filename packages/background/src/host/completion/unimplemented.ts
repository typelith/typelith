import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

export const begin: typeof Contract.begin = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };
