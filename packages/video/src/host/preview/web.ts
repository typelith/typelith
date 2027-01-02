import type { Element } from "@lapisui/core";
import { unsupported } from "@lapisui/capability-types";
import type { VideoPlayer } from "../../contract.d.ts";
import { readPresentation } from "../lifetime.js";

export function show(player: VideoPlayer, element: Element): Disposable {
  const p = readPresentation(player);
  if (p.kind !== "web") unsupported();
  const video = p.element;
  video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover";
  (element as unknown as HTMLElement).prepend(video);
  let done = false;
  return { [Symbol.dispose]() { if (done) return; done = true; video.remove(); } };
}
