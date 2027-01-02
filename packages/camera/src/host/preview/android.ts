import type * as Contract from "../../preview-contract.d.ts";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import { unsupported } from "@lapisui/capability-types";
import { ExternalPreview } from "../preview.js";

export const show: typeof Contract.show = (session, element) => {
  const preview = session.preview;
  if (!(preview instanceof ExternalPreview)) unsupported();
  const unbind = showExternalTexture(element, ExternalPreview.slot(preview));
  let done = false;
  return { [Symbol.dispose]() { if (done) return; done = true; unbind(); } };
};
