import type * as Contract from "../../preview-contract.d.ts";
import { showExternalTexture } from "lapisui/external-runtime";
import { unsupported } from "@lapisui/core-types";

export const showPreview: typeof Contract.showPreview = (session, element) => {
  const preview = session.preview;
  if (preview.kind !== "external-texture") unsupported();
  return showExternalTexture(element, preview.slot);
};
