import type * as Contract from "../../preview-contract.d.ts";
import { showExternalTexture } from "@lapisui/core/external-runtime";
import { unsupported } from "@lapisui/capability-types";

export const showPreview: typeof Contract.showPreview = (session, element) => {
  const preview = session.preview;
  if (preview.kind !== "external-texture") unsupported();
  return showExternalTexture(element, preview.slot);
};
