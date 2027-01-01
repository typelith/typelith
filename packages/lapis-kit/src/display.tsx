import * as P from '@lapisui/primitives';
import { Icon, Show, View, Image, Text, type ImageProps, type ScrollProps, type SwipeOptions, type TextProps, type ViewProps, type Child, type ClassValue } from '@lapisui/core';
import type { PropsOf } from './props.js';
import { part } from './overrides.js';

export interface ProgressProps extends P.ProgressProps { fillClass?: ClassValue }
export function Progress(p: ProgressProps): Child {
  const fill = p.children ?? <View class={[part('fill'), p.value === undefined && part('skeleton'), p.fillClass]} style={fillStyle(p)} />;
  return <P.Progress {...p} class={[part('progress'), p.class]}>{fill}</P.Progress>;
}
function fillStyle(p: ProgressProps): { width: string } {
  const max = p.max !== undefined && p.max > 0 ? p.max : 100;
  return { width: p.value === undefined ? '100%' : Math.min(1, Math.max(0, p.value / max)) * 100 + '%' };
}

export type AccordionProps = P.AccordionProps;
export function Accordion(p: AccordionProps): Child {
  // a spread keeps one member of the props union (the single / multiple value types differ)
  return p.type === 'single' ? <P.Accordion {...p} class={[part('column'), p.class]} /> : <P.Accordion {...p} class={[part('column'), p.class]} />;
}
Accordion.Item = (p: PropsOf<typeof P.Accordion.Item>): Child => <P.Accordion.Item {...p} class={[part('section'), p.class]} />;
Accordion.Trigger = (p: PropsOf<typeof P.Accordion.Trigger>): Child => {
  const children = [p.children, <Icon name="chevron-down" class={part('down')} />];
  return <P.Accordion.Trigger {...p} class={[part('header'), p.class]}>{children}</P.Accordion.Trigger>;
};
Accordion.Content = (p: PropsOf<typeof P.Accordion.Content>): Child => <P.Accordion.Content {...p} class={[part('panel'), p.class]} />;

export interface CollapsibleProps extends P.CollapsibleProps {}
export function Collapsible(p: CollapsibleProps): Child {
  return <P.Collapsible {...p} class={[part('column'), p.class]} />;
}
Collapsible.Trigger = (p: PropsOf<typeof P.Collapsible.Trigger>): Child => {
  const children = [p.children, <Icon name="chevron-down" class={part('down')} />];
  return <P.Collapsible.Trigger {...p} class={[part('header'), p.class]}>{children}</P.Collapsible.Trigger>;
};
Collapsible.Content = (p: PropsOf<typeof P.Collapsible.Content>): Child => <P.Collapsible.Content {...p} class={[part('panel'), p.class]} />;

export interface ScrollAreaProps extends ScrollProps {}
/** With a scrollbar over its right edge (a browser shows its own). */
export const ScrollArea = (p: ScrollProps): Child => <P.ScrollArea {...p} class={[part('scroll'), p.class]}>
  {p.children}
  <Show when={!p.horizontal}><P.ScrollArea.Scrollbar class={part('scrollbar')}><P.ScrollArea.Thumb class={part('scrollbar-thumb')} /></P.ScrollArea.Scrollbar></Show>
</P.ScrollArea>;
export interface SwipeableProps extends ViewProps, SwipeOptions {}
export const Swipeable: typeof P.Swipeable = (p: PropsOf<typeof P.Swipeable>): Child => <P.Swipeable {...p} class={[part('swipe'), p.class]} />;
export interface CardProps extends ViewProps {}
export const Card = (p: ViewProps): Child => <View {...p} class={[part('card'), p.class]} />;
export interface BadgeProps extends TextProps {}
export const Badge = (p: TextProps): Child => <Text {...p} class={[part('badge'), p.class]} />;
export interface AvatarProps extends ImageProps { alt: string }
export function Avatar(p: AvatarProps): Child {
  if (p.src !== undefined) return <Image {...p} class={[part('avatar'), p.class]} />;
  // by code point: a surrogate pair is not cut in two
  const initials = p.children ?? Array.from(p.alt).slice(0, 2).join('');
  return <View role="img" aria-label={p.alt} class={[part('avatar'), p.class]}>{initials}</View>;
}
export interface SkeletonProps extends ViewProps {}
export function Skeleton(p: SkeletonProps): Child {
  return <View {...p} aria-hidden class={[part('skeleton'), p.class]} />;
}
export interface SpinnerProps extends ViewProps {}
export function Spinner(p: SpinnerProps): Child {
  return <View {...p} aria-label={p['aria-label'] ?? 'Loading'} role="progressbar" class={[part('spinner'), p.class]} />;
}
export interface EmptyProps extends ViewProps {}
export const Empty = (p: ViewProps): Child => <View {...p} class={[part('empty'), p.class]} />;
export interface SeparatorProps extends P.SeparatorProps {}
export const Separator = (p: PropsOf<typeof P.Separator>): Child => <P.Separator {...p} class={[part('separator'), p.class]} />;
export interface KbdProps extends TextProps {}
export const Kbd = (p: TextProps): Child => <Text {...p} class={[part('kbd'), p.class]} />;
export interface ListRowProps extends ViewProps {}
export const ListRow = (p: ViewProps): Child => <View {...p} class={[part('row'), p.class]} />;
