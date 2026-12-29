import { PlatformError } from "@lapisui/core-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
export { reject as createSigningKey, reject as getSigningKey, reject as sign, reject as deleteSigningKey };
