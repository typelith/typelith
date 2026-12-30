import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const getPermissions: typeof Contract.getPermissions = reject;
export const requestPermissions: typeof Contract.requestPermissions = reject;
export const recognize: typeof Contract.recognize = reject;
