import { strictEqual } from 'lith:test';
import { View } from '@lapisui/core';
import { renderNativeTest } from '@lapisui/core/testing';
import { popupMenu } from '@lapisui/primitives';
import { elementOf, firstChildOf, getAttribute, nextSiblingOf } from '../../../../lapis/src/host/testing/probe.js';

export async function popup(): Promise<void> {
  const app = renderNativeTest(() => View({}), { width: 320, height: 200 });
  try {
    app.frame();
    const ran: string[] = [];
    const answer = popupMenu([
      { id: 'copy', label: 'Copy', run: () => { ran.push('copy'); } },
      { id: 'paste', label: 'Paste', run: () => { ran.push('paste'); } },
    ], { x: 40, y: 30 });
    app.frame();
    app.frame();
    const items: number[] = [];
    function visit(node: number): void {
      if (getAttribute(node, 'role') === 'menuitem') items.push(node);
      for (let child = firstChildOf(node); child !== 0; child = nextSiblingOf(child)) visit(child);
    }
    visit(app.root);
    strictEqual(items.length, 2, 'both menu items are drawn');
    const box = app.bounds(elementOf(items[1]!));
    app.click(box.left + box.width / 2, box.top + box.height / 2);
    strictEqual(ran.join(','), 'paste');
    strictEqual(await answer, true);
  } finally { app.dispose(); }
}
