import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/core-types";

async function reject(): Promise<never> { return unsupported(); }

export const listVoices: typeof Contract.listVoices = reject;
export const speak: typeof Contract.speak = reject;
