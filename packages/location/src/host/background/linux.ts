import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

// GeoClue2 has no background grant and no geofence service: a client lives while its connection does and the system decides
// nothing about "always" access. This sub-entry is isolated, so on Linux it is the typed unsupported error, not a
// foreground feed under another name.
async function reject(): Promise<never> { return unsupported(); }

export const requestBackground: typeof Contract.requestBackground = reject;
export const watchBackground: typeof Contract.watchBackground = reject;
export const monitor: typeof Contract.monitor = reject;
export const crossings: typeof Contract.crossings = reject;
