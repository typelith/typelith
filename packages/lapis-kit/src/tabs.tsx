import { attachments, createContext, onMount, ResizeObserver, View, type Child, type Element } from '@lapisui/core';
import { hitThrough, isElementConnected, lazyChild, motionValue } from '@lapisui/core/bridge';
import { defer, effect, signal } from '@lapisui/core/signals';
import * as P from '@lapisui/primitives';
import type { PropsOf } from './props.js';
import { part } from './overrides.js';

export interface TabsProps extends P.TabsProps {}
export function Tabs(p: TabsProps): Child {
  return <P.Tabs {...p} class={[part('column'), p.class]} />;
}

class Indicator {
  readonly x = motionValue(0);
  readonly y = motionValue(0);
  readonly size = signal({ width: 0, height: 0 });
  readonly tabs = new Map<Element, () => string>();
  readonly selected = P.useTabsValue();
  readonly observer = new ResizeObserver(() => this.measure());
  list?: Element;

  measure(): void {
    const value = this.selected();
    if (!this.list) return;
    const origin = this.list.getBoundingClientRect();
    for (const [tab, key] of this.tabs) {
      if (key() !== value) continue;
      const rect = tab.getBoundingClientRect();
      const x = rect.left - origin.left, y = rect.top - origin.top;
      if (this.size.peek().width === 0) {
        this.x.set(x);
        this.y.set(y);
      } else {
        void this.x.animateTo(x, { type: 'spring', visualDuration: 0.24, bounce: 0.1 });
        void this.y.animateTo(y, { type: 'spring', visualDuration: 0.24, bounce: 0.1 });
      }
      this.size.value = { width: rect.width, height: rect.height };
      return;
    }
    this.size.value = { width: 0, height: 0 };
  }
}
const current = createContext<Indicator | undefined>(undefined);
Tabs.List = (p: P.TabsListProps): Child => lazyChild(() => {
  const marker = new Indicator();
  defer(() => marker.observer.disconnect());
  const indicator = <View aria-hidden use={hitThrough} class={part('indicator')}
    style={{ top: 0, left: 0, translateX: marker.x, translateY: marker.y, width: marker.size.value.width, height: marker.size.value.height }} />;
  const use = attachments((element: Element) => {
    marker.list = element;
    marker.observer.observe(element);
    const back = signal(0);
    effect(() => {
      void back.value;
      if (isElementConnected(element)) { marker.measure(); return; }
      // The page is covered: the selection may change now, and nothing reports the list when it is back at its old size.
      void marker.selected();
      onMount(() => { back.value++; });
    });
  }, p.use);
  const children = [indicator, p.children];
  return current.Provider({ value: marker, children: <P.Tabs.List {...p} class={[part('list'), p.class]} use={use}>{children}</P.Tabs.List> });
});
Tabs.Trigger = (p: P.TabsTriggerProps): Child => lazyChild(() => {
  const marker = current.value;
  const use = attachments((element: Element) => {
    if (!marker) return;
    marker.tabs.set(element, () => p.value);
    marker.observer.observe(element);
    defer(() => { marker.tabs.delete(element); marker.observer.unobserve(element); });
  }, p.use);
  return <P.Tabs.Trigger {...p} class={[part('tab'), p.class]} use={use} />;
});
Tabs.Content = (p: PropsOf<typeof P.Tabs.Content>): Child => <P.Tabs.Content {...p} class={[part('panel'), p.class]} />;
