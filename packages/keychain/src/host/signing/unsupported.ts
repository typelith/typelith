import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
export { reject as createSigningKey, reject as getSigningKey, reject as sign, reject as deleteSigningKey };
