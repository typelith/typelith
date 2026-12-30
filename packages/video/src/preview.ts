import type { Element } from "@lapisui/core";
import type { VideoView } from "./contract.d.ts";
import { show } from "#preview";

/** Fill an element like the camera preview. Unbind before removing it. The player stays open. */
export const showVideo: (player: VideoView, element: Element) => () => void = show;
