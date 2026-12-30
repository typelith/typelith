import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export { PlatformError, type Source } from "@lapisui/capability-types";
export const saveToLibrary: typeof Contract.saveToLibrary = host.saveToLibrary;
