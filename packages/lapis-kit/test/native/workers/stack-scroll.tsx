import { NavigationStack, Scroll, Single, View, type Element } from '@lapisui/core';
import { tracked } from '@lapisui/core/signals';
import { renderNativeTest } from '@lapisui/core/testing';
import { strictEqual } from 'lith:test';

/** A page is covered while its scroll event is on the way: the event waits for the page to be back in the window. */
export function stackScroll(): void {
  const pages = tracked.Array(['home']), seen: number[] = [];
  const app = renderNativeTest(() => <View style={{ width: 320, height: 100 }}>
    <NavigationStack entries={pages} scene={Single}>{page => page !== 'home' ? <View /> :
      <Scroll style={{ width: '100%', height: '100%' }} onScroll={e => { seen.push((e.currentTarget as Element).getBoundingClientRect().height); }}>
        <View style={{ width: '100%', height: 1000 }} />
      </Scroll>}</NavigationStack>
  </View>, { width: 320, height: 100 });
  try {
    app.frame(16);
    app.move(160, 50);
    app.wheel(0, 40);
    app.frame(16);
    app.frame(16);
    const before = seen.length;
    strictEqual(before > 0, true, 'a page in the window hears its scrolling');
    app.wheel(0, 40);
    pages.push('detail');
    for (let i = 0; i < 4; i++) app.frame(16);
    strictEqual(seen.length, before, 'a covered page hears nothing');
    pages.pop();
    for (let i = 0; i < 4; i++) app.frame(16);
    strictEqual(seen.length > before, true, 'it hears of it when it is back');
    strictEqual(seen.at(-1), 100);
  } finally { app.dispose(); }
}
