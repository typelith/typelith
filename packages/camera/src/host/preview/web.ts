import { webElement } from "../preview.js";
import type * as Contract from "../../preview-contract.d.ts";

export const show: typeof Contract.show = (session, element) => {
  const video = webElement(session) as HTMLVideoElement;
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  // People expect a mirror of a camera that looks at them.
  const mirror = track?.getSettings().facingMode === "user" ? "transform:scaleX(-1);" : "";
  video.style.cssText = `position:absolute;inset:0;width:100%;height:100%;object-fit:cover;${mirror}`;
  (element as unknown as HTMLElement).prepend(video);
  let done = false;
  return { [Symbol.dispose]() { if (done) return; done = true; video.remove(); } };
};
