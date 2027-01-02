import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { NowPlaying, AudioPlayer, AudioProgress, PlaybackCommand } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed, type PlaybackStatus, type MediaRequest } from "@lapisui/capability-types";
export const open: typeof Contract.open = host.open;
