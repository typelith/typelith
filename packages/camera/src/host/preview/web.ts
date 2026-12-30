import type * as Contract from "../../preview-contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

export const showPreview: typeof Contract.showPreview = (session, element) => {
  const preview = session.preview;
  if (preview.kind !== "web") unsupported();
  const video = preview.element as HTMLVideoElement;
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  // People expect a mirror of a camera that looks at them.
  const mirror = track?.getSettings().facingMode === "user" ? "transform:scaleX(-1);" : "";
  video.style.cssText = `position:absolute;inset:0;width:100%;height:100%;object-fit:cover;${mirror}`;
  (element as unknown as HTMLElement).prepend(video);
  return () => { video.remove(); };
};
