import { NavigationStack, Single, View } from '@lapisui/core';
import { signal, tracked } from '@lapisui/core/signals';
import { renderNativeTest } from '@lapisui/core/testing';
import { strictEqual } from 'lith:test';
import { Tabs } from '@lapisui/kit';
import { elementOf, firstChildOf, getAttribute, nextSiblingOf } from '../../../../lapis/src/host/testing/probe.js';

/** The selection of a covered page changes and the page comes back at its old size: the marker is under the new tab. */
export function coveredTabs(): void {
  const pages = tracked.Array(['tabs']), selected = signal('a');
  const app = renderNativeTest(() => View({ style: { width: 320, height: 100 }, children: NavigationStack({ entries: pages, scene: Single,
    children: page => page !== 'tabs' ? View({}) : Tabs({ get value() { return selected.value; }, children: Tabs.List({ children: [
      Tabs.Trigger({ value: 'a', style: { width: 80 }, children: 'One' }), Tabs.Trigger({ value: 'b', style: { width: 80 }, children: 'Two' }),
    ] }) }) }) }), { width: 320, height: 100 });
  const settle = (): void => { for (let i = 0; i < 90; i++) app.frame(16); };
  try {
    settle();
    let list = 0;
    const tabs: number[] = [];
    function visit(node: number): void {
      const role = getAttribute(node, 'role');
      if (role === 'tablist') list = node;
      if (role === 'tab') tabs.push(node);
      for (let child = firstChildOf(node); child !== 0; child = nextSiblingOf(child)) visit(child);
    }
    visit(app.root);
    strictEqual(tabs.length, 2);
    const marker = firstChildOf(list);
    const left = (node: number): number => Math.round(app.bounds(elementOf(node)).left);
    strictEqual(left(marker), left(tabs[0]!), 'under the first tab');
    pages.push('cover');
    settle();
    selected.value = 'b';
    settle();
    pages.pop();
    settle();
    strictEqual(left(tabs[1]!) > left(tabs[0]!), true);
    strictEqual(left(marker), left(tabs[1]!), 'under the tab selected while the page was covered');
  } finally { app.dispose(); }
}
