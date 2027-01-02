import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
import { latest, queued } from "@lapisui/capability-types/feed";

// GeoClue2 has no background grant and no geofence service: a client lives while its connection does and the system decides
// nothing about "always" access. This sub-entry is isolated, so on Linux it is the typed unsupported error, not a
// foreground feed under another name.
async function reject(): Promise<never> { return unsupported(); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const watch: typeof Contract.watch = opts => latest(reject, opts?.signal);
export const monitor: typeof Contract.monitor = reject;
export const crossings: typeof Contract.crossings = opts => queued(reject, opts?.signal);
