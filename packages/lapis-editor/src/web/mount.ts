import { render, type Child, type RenderTarget } from "@lapisui/core"

// Lapis types getClientRects as an array, browsers expose DOMRectList.
// Only actual browser elements reach the Web renderer.
export function mount(child: () => Child, target: HTMLElement) {
  if (!(target instanceof HTMLElement)) throw new TypeError("Expected a browser mount target")
  return render(child, target as unknown as RenderTarget)
}
