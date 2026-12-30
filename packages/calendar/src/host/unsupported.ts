import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const presentAddEventDialog: typeof Contract.presentAddEventDialog = reject;
