/** What the anchored contents (Popover, Menu, Select) share: placed against `target`, `data-side` is the side they are on. */
import { ResizeObserver, Scroll, type Attachment, type Child, type CSSProperties, type Element } from '@lapisui/core';
import { defer, signal } from '@lapisui/core/signals';
import { anchor, anchorAlign, anchorSide, type AnchorOptions, type AnchorSide, type Placement } from './behaviors.js';
import type { Own } from './shared.js';

export function anchored(target: () => Element | undefined, options: AnchorOptions, defaultPlacement?: Placement): { use: Attachment<Element>; attrs: [string, () => string][]; side: () => AnchorSide } {
  const placed = signal<AnchorSide>(anchorSide(options, defaultPlacement));
  return {
    use: anchor(target, options, next => { placed.value = next; }, defaultPlacement),
    attrs: [['data-side', () => placed.value], ['data-align', () => anchorAlign(options, defaultPlacement)]],
    side: () => placed.value,
  };
}
/** With `fit` the content is as long as the room allows and scrolls. What is `beside` the children must not be clipped: they scroll inside. */
export function fitted(p: AnchorOptions & { children?: Child }, beside?: Child): Pick<Own, 'children' | 'style'> {
  if (!p.fit) return {};
  if (beside === undefined) return { style: () => ({ display: 'flex', flexDirection: 'column', overflow: 'auto' }) };
  return { children: [Scroll({ get children() { return p.children; } }), beside], style: () => ({ display: 'flex', flexDirection: 'column' }) };
}
/** A list of values is at least as wide as the field that opens it, unless its own style has a `minWidth`. */
export function asWide(field: () => Element | undefined, user: () => CSSProperties | undefined): { use: Attachment<Element>; style: () => CSSProperties | undefined } {
  const width = signal(0);
  return {
    use: () => {
      const element = field();
      if (element === undefined) return;
      const observer = new ResizeObserver(() => { width.value = element.getBoundingClientRect().width; });
      observer.observe(element);
      defer(() => observer.disconnect());
    },
    style: () => width.value > 0 && user()?.minWidth === undefined ? { minWidth: width.value } : undefined,
  };
}
