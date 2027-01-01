import type * as Contract from "../../preview-contract.d.ts";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import { unsupported } from "@lapisui/capability-types";
import { ExternalPreview } from "../preview.js";

export const showPreview: typeof Contract.showPreview = (session, element) => {
  const preview = session.preview;
  if (!(preview instanceof ExternalPreview)) unsupported();
  return showExternalTexture(element, ExternalPreview.slot(preview));
};
