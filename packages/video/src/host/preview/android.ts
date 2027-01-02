import type { Element } from "@lapisui/core";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import { unsupported } from "@lapisui/capability-types";
import type { VideoPlayer } from "../../contract.d.ts";
import { readPresentation } from "../lifetime.js";

export function show(player: VideoPlayer, element: Element): Disposable {
  const p = readPresentation(player);
  if (p.kind !== "texture") unsupported();
  const unbind = showExternalTexture(element, Number(p.id));
  let done = false;
  return { [Symbol.dispose]() { if (done) return; done = true; unbind(); } };
}
