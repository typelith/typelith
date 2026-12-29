import type { Element } from "lapisui";
import { showExternalTexture } from "lapisui/external-runtime";
import { unsupported } from "@lapisui/core-types";
import type { VideoView } from "../../contract.d.ts";

export function show(player: VideoView, element: Element) {
  const p = player.presentation();
  if (p.kind !== "texture") unsupported();
  return showExternalTexture(element, Number(p.id));
}
