import type { Element } from "@lapisui/core";
import type { VideoPlayer } from "./contract.d.ts";
import { show as hostShow } from "#preview";

export type { VideoPlayer } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
/** Fill an element like the camera preview. Dispose before removing it. The player stays open. */
export const show: (source: VideoPlayer, element: Element) => Disposable = hostShow;
