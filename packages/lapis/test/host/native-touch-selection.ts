// selecting static text with a finger, through the headless compositor: who wins a press (long press, scroll, link,
// long-press menu), the handles, the bar, crossing paragraphs and the scroll at a container's edge.
import { Input, Link, Scroll, Text, TextArea, View, ref } from '../../src/index.js';
import { createEditableSurface, editable, leafId } from '../../src/edit-surface.js';
import { press } from '../../src/interaction/gestures.js';
import { firstChildOf, getAttribute, getSelection, nextSiblingOf, nodeH, nodeW, renderNativeTest, scrollTo, styleField } from '../../src/host/testing/probe.js';
import { selectable } from '../../src/host/input/selection.js';
import { screenPos } from '../../src/host/window/geometry.js';
import type { NativeElement } from '../../src/native.js';
import type { Element, InputElement } from '../../src/dom/dom-types.js';

function equal<T>(actual: T, expected: T, what: string): void {
  if (actual !== expected) throw new Error(what + ': expected ' + String(expected) + ', got ' + String(actual));
}
function ok(value: boolean, what: string): void { if (!value) throw new Error(what); }

interface Part { x: number; y: number; w: number; h: number }

let list!: Element, first!: Element, link!: Element, pressed!: Element;

export async function run(): Promise<void> {
  const line = { fontSize: 16, lineHeight: 24 } as const;
  let clicks = 0, longs = 0, cancels = 0;
  const rows: Element[] = [];
  const app = renderNativeTest(() => Scroll({
    ref: (e: Element) => { list = e; }, style: { width: 320, height: 400 }, onPointerCancel: () => { cancels++; },
    children: [
      Text({ ref: (e: Element) => { first = e; }, style: line, children: 'alpha beta gamma' }),
      Link({ ref: (e: Element) => { link = e; }, href: '#x', style: line, onClick: () => { clicks++; }, children: 'linked words' }),
      View({ ref: (e: Element) => { pressed = e; }, use: [press({ onLongPress: () => { longs++; } })], children: Text({ style: line, children: 'menu row' }) }),
      ...Array.from({ length: 40 }, (_, i) => Text({ ref: (e: Element) => { rows[i] = e; }, style: line, children: 'row number ' + i })),
    ],
  }), { width: 320, height: 400 });
  const text = (): string => getSelection().toString();
  const at = (e: Element, dx: number): [number, number] => { const b = e.getBoundingClientRect(); return [b.left + dx, b.top + 12]; };
  /** The knobs' and the bar's boxes: the visible children of the overlay, the last node of the root. */
  function lastChild(n: number): number { let last = 0; for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c)) last = c; return last; }
  function parts(): Part[] {
    const out: Part[] = [], layer = lastChild(app.root);
    if (layer === nodeOf(list)) return out;
    for (let c = firstChildOf(lastChild(layer)); c !== 0; c = nextSiblingOf(c)) {
      if (styleField(c, 1) !== 2) out.push({ x: screenPos(c, 0), y: screenPos(c, 1), w: nodeW(c), h: nodeH(c) });
    }
    return out;
  }
  const nodeOf = (e: Element): number => (e as NativeElement).node;
  async function long(x: number, y: number): Promise<void> {
    app.touch(1, x, y);
    app.frame(16);
    await app.waitIoAsync(560);
    app.frame(16); // brings what the finger did until now
    app.frame(16);
  }
  function lift(x: number, y: number): void { app.touch(3, x, y); app.advance(320); }
  function tap(x: number, y: number): void { app.touch(1, x, y); app.frame(16); app.touch(3, x, y); app.advance(64); }
  app.frame(16);

  // A tap is a tap, a short press selects nothing.
  tap(...at(first, 60));
  equal(text(), '', 'tap');
  equal(parts().length, 0, 'nothing around a caret');

  // A long press selects the word; the bar waits for the finger to leave.
  await long(...at(first, 60));
  equal(text(), 'beta', 'long press');
  equal(cancels, 1, 'the program loses the press');
  equal(parts().length, 2, 'two handles while the finger is down');
  // Held and moved it extends by words, and does not scroll.
  app.touch(2, ...at(first, 120));
  app.frame(16);
  equal(text(), 'beta gamma', 'extended by a word');
  app.touch(2, ...at(rows[0]!, 60));
  app.frame(16);
  ok(text().startsWith('beta gamma\nlinked words\nmenu row\nrow number'), 'across paragraphs: ' + text());
  equal(app.scrollY(nodeOf(list)), 0, 'the list stayed');
  app.touch(2, ...at(first, 60));
  app.frame(16);
  equal(text(), 'beta', 'and back');
  lift(...at(first, 60));
  equal(parts().length, 3, 'handles and bar');

  // The end handle: into the next paragraph, never onto the other end.
  let [start, end, bar] = parts() as [Part, Part, Part];
  const grab: [number, number] = [end.x + end.w / 2, end.y + 10];
  app.touch(1, ...grab);
  app.frame(16);
  app.touch(2, grab[0], grab[1] + 24);
  app.frame(16);
  ok(text().startsWith('beta gamma\nlinked'), 'the end moved a line down: ' + text());
  app.touch(2, start.x + start.w / 2, grab[1]);
  app.frame(16);
  ok(text().length > 0, 'never empty');
  app.touch(2, 2, grab[1]);
  app.frame(16);
  equal(text(), 'alpha ', 'the ends swap when they cross');
  app.touch(2, ...grab);
  app.frame(16);
  lift(...grab);
  equal(text(), 'beta', 'back at the word');
  equal(app.scrollY(nodeOf(list)), 0, 'a handle does not scroll');

  // Select all, then Copy: the clipboard has it and the selection is gone.
  [start, end, bar] = parts() as [Part, Part, Part];
  tap(bar.x + bar.w - 20, bar.y + 24);
  ok(text().startsWith('alpha beta gamma\n') && text().endsWith('row number 39'), 'select all');
  app.advance(320);
  const only = parts()[parts().length - 1]!;
  ok(only.w < bar.w, 'nothing left to select: Copy alone');
  tap(only.x + only.w / 2, only.y + 24);
  ok(app.ime.clipboard().endsWith('row number 39'), 'copied');
  equal(text(), '', 'cleared after the copy');
  app.advance(320);
  await app.waitIoAsync(150);
  app.frame(16);
  equal(parts().length, 0, 'the overlay is gone');

  // A tap elsewhere clears.
  await long(...at(first, 60));
  lift(...at(first, 60));
  tap(...at(rows[3]!, 200));
  equal(text(), '', 'tap elsewhere');

  // Moving first scrolls and never selects.
  app.touch(1, 100, 300);
  app.frame(16);
  for (let i = 1; i <= 6; i++) { app.touch(2, 100, 300 - i * 10); app.frame(16); }
  await app.waitIoAsync(560);
  app.frame(16);
  app.touch(3, 100, 240);
  app.advance(1600);
  ok(app.scrollY(nodeOf(list)) > 20, 'scrolled');
  equal(text(), '', 'a scroll selects nothing');
  scrollTo(nodeOf(list), { top: 0 });
  app.advance(64);

  // So does a finger that moved in time, when a slow frame reads its moves only after the time of a long press.
  const longsBefore = longs;
  for (const from of [at(rows[8]!, 60), at(pressed, 20)]) {
    app.touch(1, ...from);
    app.frame(16);
    app.touch(2, from[0], from[1] - 30);
    await app.waitIoAsync(560);
    app.frame(16);
    app.touch(3, from[0], from[1] - 30);
    app.advance(1600);
    scrollTo(nodeOf(list), { top: 0 });
    app.advance(64);
  }
  equal(text(), '', 'a late move selects nothing');
  equal(longs, longsBefore, 'and is no long press of an element');

  // Links: a tap follows, a long press selects and does not follow.
  tap(...at(link, 20));
  equal(clicks, 1, 'tap on a link');
  await long(...at(link, 20));
  lift(...at(link, 20));
  equal(text(), 'linked', 'long press on a link');
  equal(clicks, 1, 'no click after it');
  tap(...at(rows[3]!, 200));

  // An element with its own long press keeps it.
  await long(...at(pressed, 20));
  lift(...at(pressed, 20));
  equal(longs, 1, 'its long press');
  equal(text(), '', 'and no selection');

  // At the edge the list scrolls under a still finger and the selection grows.
  await long(...at(first, 60));
  app.touch(2, 100, 395);
  for (let i = 0; i < 60; i++) app.frame(16);
  const reached = app.scrollY(nodeOf(list));
  ok(reached > 100, 'auto-scroll: ' + reached);
  ok(text().includes('row number 2' + '0'), 'the selection follows: ' + text().slice(-20));
  app.touch(2, 100, 200);
  app.advance(64);
  const stopped = app.scrollY(nodeOf(list));
  app.advance(320);
  equal(app.scrollY(nodeOf(list)), stopped, 'and stops with the finger');
  lift(100, 200);
  await app.waitIoAsync(200);
  app.advance(64);
  equal(parts().length, 2, 'the start scrolled away: one handle and the bar');
  app.stop();

  await editableTouch();
}

async function editableTouch(): Promise<void> {
  const line = { fontSize: 16, lineHeight: 24 } as const;
  const staticRef = ref<Element>(), inputRef = ref<InputElement>(), roInputRef = ref<InputElement>();
  const surfaceRef = ref<Element>(), p1Ref = ref<Element>(), p2Ref = ref<Element>(), roLineRef = ref<Element>();
  const doc = createEditableSurface();
  const roDoc = createEditableSurface({ readOnly: true });
  let surfaceSelection = '';
  doc.listen(b => {
    if ('anchor' in b.selection) {
      surfaceSelection = `${b.selection.anchor.leaf}:${b.selection.anchor.offset}-${b.selection.head.leaf}:${b.selection.head.offset}`;
    }
  });
  const app = renderNativeTest(() => View({
    style: { width: 360, height: 480, gap: 12, padding: 12 },
    children: [
      Text({ ref: staticRef, style: line, children: 'static header words' }),
      Input({ ref: inputRef, defaultValue: 'alpha beta gamma', style: { width: 300, height: 40, ...line } }),
      Input({ ref: roInputRef, readOnly: true, defaultValue: 'fixed delta text', style: { width: 300, height: 40, ...line } }),
      TextArea({ defaultValue: 'multi one\nmulti two', style: { width: 300, height: 56, ...line } }),
      View({
        ref: surfaceRef, use: editable(doc), style: { width: 300 },
        children: [
          Text({ ref: p1Ref, style: line, children: 'rich first line' }),
          Text({ ref: p2Ref, style: line, children: 'rich second line' }),
        ],
      }),
      View({
        use: editable(roDoc), style: { width: 300 },
        children: Text({ ref: roLineRef, style: line, children: 'readonly surface words' }),
      }),
    ],
  }), { width: 360, height: 480 });
  const staticEl = staticRef.value!, inputEl = inputRef.value!, roInputEl = roInputRef.value!;
  const surfaceBox = surfaceRef.value!, p1 = p1Ref.value!, p2 = p2Ref.value!, roLine = roLineRef.value!;

  function lastChild(n: number): number { let last = 0; for (let c = firstChildOf(n); c !== 0; c = nextSiblingOf(c)) last = c; return last; }
  function overlayNode(): number {
    const layer = lastChild(app.root);
    return layer !== firstChildOf(app.root) ? lastChild(layer) : 0;
  }
  function parts(): Part[] {
    const out: Part[] = [], ov = overlayNode();
    if (ov === 0) return out;
    for (let c = firstChildOf(ov); c !== 0; c = nextSiblingOf(c)) {
      if (styleField(c, 1) !== 2) out.push({ x: screenPos(c, 0), y: screenPos(c, 1), w: nodeW(c), h: nodeH(c) });
    }
    return out;
  }
  function buttons(): Part[] {
    const out: Part[] = [], ov = overlayNode();
    if (ov === 0) return out;
    const bar = lastChild(ov);
    if (styleField(bar, 1) === 2) return out;
    for (let c = firstChildOf(bar); c !== 0; c = nextSiblingOf(c)) {
      if (getAttribute(c, 'role') === 'button' && styleField(c, 1) !== 2) {
        out.push({ x: screenPos(c, 0), y: screenPos(c, 1), w: nodeW(c), h: nodeH(c) });
      }
    }
    return out;
  }
  const at = (e: Element, dx: number, dy = 14): [number, number] => { const b = e.getBoundingClientRect(); return [b.left + dx, b.top + dy]; };
  async function long(x: number, y: number): Promise<void> {
    app.touch(1, x, y);
    app.frame(16);
    await app.waitIoAsync(560);
    app.frame(16); // brings what the finger did until now
    app.frame(16);
  }
  function lift(x: number, y: number): void { app.touch(3, x, y); app.advance(320); }
  function tap(x: number, y: number): void { app.touch(1, x, y); app.frame(16); app.touch(3, x, y); app.advance(64); }
  app.frame(16);

  // 1. Static selectable() excludes both editable and readOnly EditableSurfaceSession leaves; focusing EditableSurfaceSession clears static selection.
  equal(selectable(leafId(p1)), false, 'editable EditableSurfaceSession leaf is not static-selectable');
  equal(selectable(leafId(roLine)), false, 'readOnly EditableSurfaceSession leaf is not static-selectable');
  await long(...at(staticEl, 70, 12));
  lift(...at(staticEl, 70, 12));
  equal(getSelection().toString(), 'header', 'static selection active');
  tap(...at(p1, 20, 12));
  equal(getSelection().toString(), '', 'focusing EditableSurfaceSession clears static selection');

  // 2. Long press on <Input>: focuses, selects word "beta", shows 2 teardrop handles + Cut/Copy/Paste/Select all.
  await long(...at(inputEl, 72, 20));
  lift(...at(inputEl, 72, 20));
  equal(inputEl.value.slice(inputEl.selectionStart ?? 0, inputEl.selectionEnd ?? 0), 'beta', 'Input word selected');
  equal(getSelection().toString(), '', 'static selection untouched');
  equal(parts().length, 3, 'Input shows two handles and bar');
  equal(buttons().length, 4, 'Input bar has Cut, Copy, Paste, Select all');

  // 3. Drag the end teardrop handle on <Input> to extend selection into "gamma".
  const [, endKnob] = parts() as [Part, Part, Part];
  const grab: [number, number] = [endKnob.x + endKnob.w / 2, endKnob.y + 10];
  app.touch(1, ...grab);
  app.frame(16);
  app.touch(2, grab[0] + 55, grab[1]);
  app.frame(16);
  lift(grab[0] + 55, grab[1]);
  ok((inputEl.selectionEnd ?? 0) > 10, 'Input end handle extended selection: ' + String(inputEl.selectionEnd));

  // 4. Tap Select all -> hides Select all (3 buttons: Cut, Copy, Paste), then tap Copy -> copies and dismisses overlay.
  let btns = buttons();
  const selectAllBtn = btns[3]!;
  tap(selectAllBtn.x + selectAllBtn.w / 2, selectAllBtn.y + 20);
  app.advance(320);
  equal(inputEl.selectionStart, 0, 'Select all start');
  equal(inputEl.selectionEnd, inputEl.value.length, 'Select all end');
  btns = buttons();
  equal(btns.length, 3, 'Select all hidden when whole Input is selected');
  const copyBtn = btns[1]!;
  tap(copyBtn.x + copyBtn.w / 2, copyBtn.y + 20);
  equal(app.ime.clipboard(), 'alpha beta gamma', 'Input Copy wrote clipboard');
  app.advance(320);
  await app.waitIoAsync(150);
  app.frame(16);
  equal(parts().length, 0, 'overlay dismissed after Copy');

  // 5. Long press on <Input> and tap Cut -> deletes word and dismisses; long press on emptied Input -> Paste bar inserts clipboard.
  await long(...at(inputEl, 72, 20));
  lift(...at(inputEl, 72, 20));
  const cutBtn = buttons()[0]!;
  tap(cutBtn.x + cutBtn.w / 2, cutBtn.y + 20);
  equal(app.ime.clipboard(), 'beta', 'Input Cut wrote clipboard');
  ok(!inputEl.value.includes('beta'), 'Input Cut removed selected word: ' + inputEl.value);
  app.advance(320);
  await app.waitIoAsync(150);
  app.frame(16);
  equal(parts().length, 0, 'overlay dismissed after Cut');

  inputEl.value = '';
  app.ime.setClipboard('pasted');
  app.frame(16);
  await long(...at(inputEl, 24, 20));
  lift(...at(inputEl, 24, 20));
  equal(parts().length, 1, 'collapsed empty Input shows bar without teardrop handles');
  btns = buttons();
  equal(btns.length, 1, 'empty Input offers Paste alone');
  tap(btns[0]!.x + btns[0]!.w / 2, btns[0]!.y + 20);
  equal(inputEl.value, 'pasted', 'Paste inserted clipboard into empty Input');
  await app.waitIoAsync(150);
  app.frame(16);
  equal(parts().length, 0, 'overlay dismissed after Paste');

  // 6. Tapping an already-focused collapsed caret shows no handles; typing hides active handles immediately.
  tap(...at(inputEl, 20, 20));
  equal(parts().length, 0, 'tapping focused collapsed caret shows no overlay');
  await long(...at(inputEl, 20, 20));
  lift(...at(inputEl, 20, 20));
  equal(parts().length, 3, 'selected pasted word');
  app.press('z');
  app.frame(16);
  await app.waitIoAsync(150);
  app.frame(16);
  equal(parts().length, 0, 'typing immediately dismisses touch handles');

  // 7. Read-only <Input> hides Cut and Paste (shows only Copy and Select all).
  await long(...at(roInputEl, 70, 20));
  lift(...at(roInputEl, 70, 20));
  equal(roInputEl.value.slice(roInputEl.selectionStart ?? 0, roInputEl.selectionEnd ?? 0), 'delta', 'readOnly Input word selected');
  equal(buttons().length, 2, 'readOnly Input bar shows only Copy and Select all');

  // 8. Rich-text EditableSurfaceSession: long press selects word, shows handles + 4-button bar, and handle drag crosses paragraphs.
  const leaf1 = leafId(p1), leaf2 = leafId(p2);
  const firstRect = doc.leafRects(leaf1, 5, 10)[0]!, [ox = 0, oy = 0] = doc.origin();
  const wx = ox + firstRect.x + firstRect.width / 2, wy = oy + firstRect.y + firstRect.height / 2;
  await long(wx, wy);
  lift(wx, wy);
  equal(surfaceSelection, `${leaf1}:5-${leaf1}:10`, 'EditableSurfaceSession long press selected "first"');
  equal(getSelection().toString(), '', 'EditableSurfaceSession long press did not trigger static selection');
  equal(parts().length, 3, 'EditableSurfaceSession shows two handles and bar');
  equal(buttons().length, 4, 'EditableSurfaceSession bar has Cut, Copy, Paste, Select all');
  const [, surfaceEnd] = parts() as [Part, Part, Part];
  const sGrab: [number, number] = [surfaceEnd.x + surfaceEnd.w / 2, surfaceEnd.y + 10];
  app.touch(1, ...sGrab);
  app.frame(16);
  app.touch(2, sGrab[0] + 20, sGrab[1] + 24);
  app.frame(16);
  lift(sGrab[0] + 20, sGrab[1] + 24);
  ok(surfaceSelection.startsWith(`${leaf1}:5-${leaf2}:`), 'EditableSurfaceSession handle drag crossed into second paragraph: ' + surfaceSelection);
  ok(surfaceBox.getBoundingClientRect().height > 0, 'surface stays mounted');

  // 9. Read-only EditableSurfaceSession hides Cut and Paste (shows only Copy and Select all).
  tap(340, 14);
  const roLeaf = leafId(roLine), roRect = roDoc.leafRects(roLeaf, 0, 8)[0]!, [rox = 0, roy = 0] = roDoc.origin();
  const rwx = rox + roRect.x + roRect.width / 2, rwy = roy + roRect.y + roRect.height / 2;
  await long(rwx, rwy);
  lift(rwx, rwy);
  equal(buttons().length, 2, 'readOnly EditableSurfaceSession bar shows only Copy and Select all');

  app.stop();
}
