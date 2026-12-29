// What an editor does with a press and with the focus. A handler of the press renders the text under it again: the editor still takes it.
import { Scroll, Text, View, ref } from '../../src/index.js';
import { expression } from '../../src/bridge.js';
import { signal } from '../../src/signals/index.js';
import { createEditableSurface, editable, nodeId } from '../../src/edit-surface.js';
import { hasPointerCapture, inputState } from '../../src/host/input/input.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import type { ScrollElement, ViewElement } from '../../src/dom/dom-types.js';

function ok(value: boolean, what: string): void { if (!value) throw new Error(what); }

export function run(): void {
  for (const touch of [false, true]) {
    const session = createEditableSurface(), turn = signal(0);
    const box = ref<ViewElement>();
    const app = renderNativeTest(() => View({
      style: { width: 200, height: 200 },
      onPointerDown: () => { turn.value++; },
      children: View({
        ref: box, use: editable(session),
        children: expression(() => turn.value % 2 ? Text({ children: 'after' }) : View({ children: Text({ children: 'before' }) })),
      }),
    }), { width: 200, height: 200 });
    app.frame(16);
    const editor = nodeId(box.value!), at = box.value!.getBoundingClientRect(), x = at.left + 8, y = at.top + 8;
    if (touch) { app.touch(1, x, y); app.frame(16); app.touch(3, x, y); app.frame(16); }
    else {
      app.pointerDown(x, y);
      ok(hasPointerCapture(editor), 'the editor drags');
      app.pointerUp(x, y);
    }
    ok(turn.value === 1, 'pressed once');
    ok(inputState().focus === editor, (touch ? 'touch' : 'mouse') + ': the editor has the focus');
    app.dispose();
  }
}

/** An editor that is taller than the window takes the focus; the title above it stays in view. */
export function tall(): void {
  const session = createEditableSurface(), scroll = ref<ScrollElement>();
  const app = renderNativeTest(() => Scroll({ ref: scroll, style: { width: 200, height: 200 }, children: [
    View({ style: { height: 60 }, children: Text({ children: 'title' }) }),
    View({ use: editable(session), style: { height: 1000 }, children: Text({ children: 'text' }) }),
  ] }), { width: 200, height: 200 });
  app.frame(16);
  session.focus();
  ok(session.hasFocus(), 'the editor has the focus');
  for (let i = 0; i < 3; i++) app.frame(16);
  ok(scroll.value!.scrollTop === 0, 'scrolled to ' + scroll.value!.scrollTop);
  app.dispose();
}

/** The system takes a touch away. What was pressed has been rendered again since: whoever is around it still hears of the end. */
export function cancelled(): void {
  for (const finger of ['first', 'second']) for (const again of [false, true]) {
    const turn = signal(0), log: string[] = [];
    let made = 0;
    const app = renderNativeTest(() => View({
      style: { width: 200, height: 200 },
      onPointerDown: () => { log.push('down'); }, onPointerUp: () => { log.push('up'); }, onPointerCancel: () => { log.push('cancel'); },
      children: [
        View({ style: { height: 80 }, onPointerCancel: () => { log.push('original'); },
          children: expression(() => { made++; const text = Text({ children: 'under the finger' }); return turn.value % 2 ? text : View({ children: text }); }) }),
        View({ style: { height: 120 }, onPointerCancel: () => { log.push('sibling'); } }),
      ],
    }), { width: 200, height: 200 });
    app.frame(16);
    if (finger === 'second') app.touch(1, 150, 150, 1);
    const id = finger === 'second' ? 2 : 1;
    app.touch(1, 20, 10, id);
    app.frame(16); // the press is heard in a frame, so what it pressed is rendered again after that one
    if (finger === 'second' && again) { app.touch(2, 20, 120, id); app.frame(16); }
    if (again) turn.value++;
    app.frame(16);
    ok(made === (again ? 2 : 1), 'what was pressed is another one now');
    app.touch(4, 20, 10, id);
    app.frame(16);
    const heard = log.join(' '), wanted = finger === 'second' ? 'down down original cancel' : 'down original cancel';
    ok(heard === wanted, finger + ' finger' + (again ? ', rendered again' : '') + ': ' + heard);
    app.dispose();
  }
}
