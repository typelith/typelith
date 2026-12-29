import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/core-types";

async function reject(): Promise<never> { return unsupported(); }

export const requestBackground: typeof Contract.requestBackground = reject;
export const watchBackground: typeof Contract.watchBackground = reject;
export const monitor: typeof Contract.monitor = reject;
export const crossings: typeof Contract.crossings = reject;
