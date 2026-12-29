// Pictures from outside the interface (a camera) in an element: crates/lapis-host `external`.
import { getNativeSession } from "../native/native.js";
import { nativeNode } from "../../native.js";
import type { Element } from "../../dom/dom-types.js";

/** Shows the frames of an external slot in `element`, which they fill like `object-fit: cover`, over its background and under its children.
 * The result ends that; call it before the element goes. */
export function showExternalTexture(element: Element, slot: number): () => void {
  const node = nativeNode(element), { compositor } = getNativeSession();
  if (!compositor.bindExternal(node, slot)) throw new Error("the element already shows a platform view");
  return () => { compositor.bindExternal(node, 0); };
}
