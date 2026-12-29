// What a drag has selected changes how the editor looks, and the element under the press may be rendered again for it: the
// drag goes on.
import { Show, Text, View, ref } from '../../src/index.js';
import { expression } from '../../src/bridge.js';
import { signal } from '../../src/signals/index.js';
import { createEditableSurface, editable, leafId, nodeId } from '../../src/edit-surface.js';
import { hasPointerCapture } from '../../src/host/input/input.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import type { TextElement, ViewElement } from '../../src/dom/dom-types.js';

function equal(actual: number, expected: number, what: string): void {
  if (actual !== expected) throw new Error(what + ': ' + actual + ', not ' + expected);
}

export function run(): void {
  goesOn();
  stops();
}

function goesOn(): void {
  const session = createEditableSurface(), turn = signal(0);
  const box = ref<ViewElement>();
  const rows: TextElement[] = [];
  const row = (i: number, text: string) => Text({ ref: (e: TextElement) => { rows[i] = e; }, style: { fontSize: 16, lineHeight: 24 }, children: text });
  const app = renderNativeTest(() => View({
    ref: box, use: editable(session), style: { width: 200 },
    children: [expression(() => turn.value % 2 ? View({ children: row(0, 'one') }) : row(0, 'one')), row(1, 'two'), row(2, 'three')],
  }), { width: 200, height: 200 });
  let head = 0, rev = 0;
  session.listen(b => {
    rev = b.rev;
    if (typeof b.selection === 'object' && 'head' in b.selection) head = b.selection.head.leaf;
  });
  app.frame(16);
  const at = box.value!.getBoundingClientRect(), x = at.left + 8, y = (i: number) => at.top + 24 * i + 12;
  app.pointerDown(x, y(0));
  app.move(x, y(1));
  app.frame(16);
  equal(head, leafId(rows[1]!), 'the drag is in the second line');
  turn.value++;
  app.frame(16);
  if (!session.commit(rev)) throw new Error('the editor did not take the new elements');
  app.frame(16);
  app.move(x, y(2));
  app.frame(16);
  equal(head, leafId(rows[2]!), 'the drag goes on to the third line');
  app.pointerUp(x, y(2));
  app.move(x, y(1));
  app.frame(16);
  equal(head, leafId(rows[2]!), 'the drag has ended');
  app.dispose();
}

/** The editor itself is taken away while its text is dragged over: the drag ends there, and the next press is one like any other. */
function stops(): void {
  const session = createEditableSurface(), shown = signal(true);
  const box = ref<ViewElement>();
  let moves = 0, presses = 0;
  const app = renderNativeTest(() => View({
    style: { width: 200, height: 200 }, onPointerMove: () => { moves++; }, onPointerDown: () => { presses++; },
    children: Show({ get when() { return shown.value; }, children: () => View({
      ref: box, use: editable(session), style: { width: 200 },
      children: [Text({ style: { fontSize: 16, lineHeight: 24 }, children: 'one' }), Text({ style: { fontSize: 16, lineHeight: 24 }, children: 'two' })],
    }) }),
  }), { width: 200, height: 200 });
  let batches = 0;
  session.listen(() => { batches++; });
  app.frame(16);
  const editor = nodeId(box.value!);
  app.pointerDown(8, 12);
  app.move(8, 36);
  app.frame(16);
  if (!hasPointerCapture(editor)) throw new Error('the editor drags');
  const was = batches;
  shown.value = false;
  app.frame(16);
  if (hasPointerCapture(editor)) throw new Error('an editor that is gone holds the pointer');
  const before = moves;
  app.move(20, 60);
  app.move(30, 12);
  app.frame(16);
  equal(batches, was, 'what an editor that is gone has heard');
  equal(moves, before + 2, 'the page hears of the pointer');
  app.pointerUp(30, 12);
  shown.value = true;
  app.frame(16);
  app.pointerDown(8, 12);
  if (!hasPointerCapture(nodeId(box.value!))) throw new Error('the editor that came back drags');
  app.pointerUp(8, 12);
  equal(presses, 2, 'presses');
  app.dispose();
}
