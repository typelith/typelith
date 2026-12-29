import { getNativeHost } from "../native/native.js";
import * as D from "../native/session.js";

/** Placement name ("bottom-start", "top", "right-end" …) to the side and alignment of Anchor mode; omitted means "bottom-start", a side alone is centered. */
export function placementOf(p: string | undefined): number {
  const s = p === undefined ? "bottom-start" : p;
  const dash = s.indexOf("-");
  const side = dash < 0 ? s : s.substring(0, dash);
  const align = dash < 0 ? "" : s.substring(dash + 1);
  const sv = side === "top" ? 1 : side === "right" ? 2 : side === "left" ? 3 : 0;
  const av = align === "start" ? 0 : align === "end" ? 2 : 1;
  return sv | (av << 2);
}

/** Current top-left of a node in root coordinates (k = 0 x, 1 y): layout plus scroll positions; anchored overlays follow their anchor (as hit testing does). */
export function screenPos(node: number, k: number): number {
  return D.isValid(node) ? getNativeHost().anchoredAt(node, k) : 0;
}

/** Both axes of a rectangle must come from the same presented frame. */
export function screenOrigin(node: number): number[] {
  return D.isValid(node) ? getNativeHost().anchoredPosition(node) : [0, 0];
}
