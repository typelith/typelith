import { unsupported } from "@lapisui/capability-types";
import type { CameraSession } from "../contract.d.ts";

export class WebPreview {
  readonly kind = "web";
  #element: object;
  constructor(element: object) { this.#element = element; }
  static element(preview: WebPreview): object { return preview.#element; }
}

export function webElement(session: CameraSession): object {
  const preview = session.preview;
  if (!(preview instanceof WebPreview)) unsupported();
  return WebPreview.element(preview);
}

export class ExternalPreview {
  readonly kind = "external-texture";
  #slot: number;
  constructor(slot: number) { this.#slot = slot; }
  static slot(preview: ExternalPreview): number { return preview.#slot; }
}
