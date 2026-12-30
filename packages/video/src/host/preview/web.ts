import type { Element } from "@lapisui/core";
import { unsupported } from "@lapisui/capability-types";
import type { VideoView } from "../../contract.d.ts";

export function show(player: VideoView, element: Element) {
  const p = player.presentation();
  if (p.kind !== "web") unsupported();
  const video = p.element;
  video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover";
  (element as unknown as HTMLElement).prepend(video);
  return () => video.remove();
}
