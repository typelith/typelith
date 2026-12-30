import type { Child, ClassValue, CSSProperties } from '@lapisui/core';
import { type ButtonProps } from './button.js';
import { tooltip, type TooltipOptions } from './behaviors.js';
import { renderPart, type PartProps } from './shared.js';
/** `class` / `style` are the button's; the bubble's are `contentClass` / `contentStyle`. */
export function Tooltip(p: ButtonProps & Omit<TooltipOptions, 'class' | 'style'> & { content: Child; contentClass?: ClassValue; contentStyle?: CSSProperties }): Child {
  const use = [tooltip(() => p.content, {
    placement: p.placement, offset: p.offset, padding: p.padding, flip: p.flip, shift: p.shift, delay: p.delay,
    get class() { return p.contentClass; }, get style() { return p.contentStyle; },
  })];
  return renderPart('button', p as PartProps, { use });
}
