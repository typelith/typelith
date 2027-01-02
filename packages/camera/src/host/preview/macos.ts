import { PlatformError } from "@lapisui/capability-types";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import type * as Contract from "../../preview-contract.d.ts";
import { MacSession } from "../macos.js";

export const show: typeof Contract.show = (session, element) => {
  const camera = MacSession.from(session).camera;
  const ticket = camera.preview();
  try {
    const hide = showExternalTexture(element, ticket);
    let hidden = false;
    return {
      [Symbol.dispose]() {
        if (hidden) return;
        hidden = true;
        try { hide(); } finally { camera.detach(ticket); }
      },
    };
  } catch (e) {
    camera.detach(ticket);
    throw new PlatformError(camera.failed() ? "HARDWARE_UNAVAILABLE" : "INTERNAL", e);
  }
};
