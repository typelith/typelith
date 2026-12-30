import { NavigationStack, Single, View, VirtualList, type Element } from '@lapisui/core';
import { tracked } from '@lapisui/core/signals';
import { renderNativeTest } from '@lapisui/core/testing';
import { strictEqual } from 'lith:test';

export function stackList(): void {
  const pages = tracked.Array(['home']), items = Array.from({ length: 50 }, (_, i) => i);
  const rows = new Map<number, Element>();
  const app = renderNativeTest(() => <View style={{ width: 320, height: 100 }}>
    <NavigationStack entries={pages} scene={Single}>{page => {
      if (page === 'home') return <View />;
      return <VirtualList each={items} size={20} style={{ width: '100%', height: '100%' }}>
        {i => <View ref={(el: Element) => { rows.set(i, el); }} style={{ width: '100%', height: 20 }} />}
      </VirtualList>;
    }}</NavigationStack>
  </View>, { width: 320, height: 100 });
  try {
    app.frame(16);
    pages.push('list');
    app.frame(16);
    app.frame(16);
    strictEqual(rows.size, 5, 'five rows fit in the viewport');
    for (let i = 0; i < 5; i++) strictEqual(rows.get(i)!.getBoundingClientRect().width, 320, 'row width');
  } finally { app.dispose(); }
}
