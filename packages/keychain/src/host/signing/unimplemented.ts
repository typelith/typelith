import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
export { reject as createKey, reject as getKey, reject as sign, reject as removeKey };
