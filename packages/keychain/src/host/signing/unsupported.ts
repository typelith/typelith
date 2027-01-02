import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
export { reject as createKey, reject as getKey, reject as sign, reject as removeKey };
