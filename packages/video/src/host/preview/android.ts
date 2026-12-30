import type { Element } from "@lapisui/core";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import { unsupported } from "@lapisui/capability-types";
import type { VideoView } from "../../contract.d.ts";

export function show(player: VideoView, element: Element) {
  const p = player.presentation();
  if (p.kind !== "texture") unsupported();
  return showExternalTexture(element, Number(p.id));
}
