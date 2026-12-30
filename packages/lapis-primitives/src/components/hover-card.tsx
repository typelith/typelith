import { Portal, Presence, View, type Child, type Element, type ViewProps } from '@lapisui/core';
import { signal } from '@lapisui/core/signals';
import { anchor, dismiss, type AnchorOptions } from './behaviors.js';
import { track } from './dialog.js';
import { renderPart, later, uid, type PartProps } from './shared.js';
import { hover } from '../primitives/hover.js';
export function HoverCard(p: ViewProps & Omit<AnchorOptions, 'fit'> & { content: Child }): Child {
  return later(() => {
    const trigger = signal<Element | undefined>(undefined), id = uid('card');
    // the card can be pointed at and tabbed into (WCAG 1.4.13)
    const card = hover({ delay: 350, leaveDelay: 150, safeTriangle: true });
    const use = [track(trigger), card.trigger], describedBy = (): string | undefined => card.open.value ? id : undefined;
    const base = { tabIndex: 0 }, state = { get describedBy() { return describedBy(); } };
    return [renderPart('view', p as PartProps, { use, base, state }),
      Presence({ get present() { return card.open.value; }, children: () => {
        const content = p.content;
        return Portal({ children: <View id={id} use={[anchor(() => trigger.value, p), card.popup, dismiss(() => card.hide(), { inside: () => [trigger.peek()] })]}>{content}</View> });
      } })];
  });
}
