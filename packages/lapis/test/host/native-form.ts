import { Button, nativeNode, Host, InputHost } from './native-components-fixture.js';
import { Input, TextArea, View, VirtualList } from '../../src/index.js';
import { Form } from '../../../lapis-primitives/src/components/index.js';
import type { Element, InputElement } from '../../src/dom/dom-types.js';
import { computed, effect, signal } from '../../src/signals/index.js';
import * as assert from './native-assert.js';
import { requestAnimationFrame } from '../../src/host/window/raf.js';

const els = new Map<string, Element | undefined>();
const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
const node = (name: string): number => nativeNode(els.get(name)!);

export function run(): void {
  const log: string[] = [];
  const app = Host.renderNativeTest(() => Form({ onSubmit: () => log.push('submit'), children: [
    Input({ ref: mark('field') }), TextArea({ ref: mark('area'), defaultValue: 'a' }), Button({ ref: mark('cancel'), onClick: () => log.push('cancel'), children: 'Cancel' }),
  ] }), { width: 400, height: 300 });
  app.frame();
  els.get('field')!.focus(); app.press('Enter'); app.frame();
  assert.deepEqual(log, ['submit']);
  app.tab(); assert.equal(InputHost.activeElement(), node('area'));
  const area = els.get('area') as import('../../src/dom/dom-types.js').TextAreaElement;
  area.setSelectionRange(1, 1); app.press('Enter'); app.frame();
  assert.equal(area.value, 'a\n');
  app.tab(); assert.equal(InputHost.activeElement(), node('cancel'));
  app.press('Enter');
  assert.deepEqual(log, ['submit', 'cancel']);
  app.dispose();
  changes();
  failingCallbacks();
  computedReads();
  removedRow();
}

// `change` is what the user (or a screen reader) left behind: a value the app writes is not one, and a controlled field keeps the app's say.
function changes(): void {
  const name = signal(''), seen: string[] = [];
  const app = Host.renderNativeTest(() => View({ children: [
    Input({ ref: mark('name'), get value() { return name.value; }, onInput: e => name.value = e.currentTarget.value, onChange: e => { seen.push(e.currentTarget.value); name.value = ''; } }),
    Input({ ref: mark('fixed'), value: 'kept', onChange: e => seen.push('fixed ' + e.currentTarget.value) }),
  ] }), { width: 400, height: 300 });
  app.frame();
  const field = els.get('name') as InputElement, fixed = els.get('fixed') as InputElement;
  field.focus(); app.frame(); app.type('abc'); app.frame();
  assert.equal(field.value, 'abc');
  app.press('Enter'); app.frame(); field.blur(); app.frame();
  assert.deepEqual(seen, ['abc']);
  field.focus(); app.frame(); app.type('d'); field.blur(); app.frame();
  assert.deepEqual(seen, ['abc', 'd']);
  app.enableAccessibility(); app.frame(); // actions run against the semantics of a frame
  assert.equal(app.perform(field, 'setValue', { value: 'x' }), true); app.frame();
  assert.deepEqual(seen, ['abc', 'd', 'x']);
  app.perform(fixed, 'setValue', { value: 'refused' }); app.frame();
  assert.equal(fixed.value, 'kept');
  assert.deepEqual(seen, ['abc', 'd', 'x']);
  app.dispose();
}

// A callback that throws neither closes the window nor stops the others; a step throws it once they have run.
function failingCallbacks(): void {
  const log: string[] = [], bad = (name: string) => (): void => { log.push(name); throw new Error(name); };
  const app = Host.renderNativeTest(() => View({ onKeyDown: () => log.push('outer'), children: Input({ ref: mark('failing'), onKeyDown: bad('key') }) }), { width: 400, height: 300 });
  app.frame();
  (els.get('failing') as InputElement).focus(); app.frame();
  for (let i = 0; i < 2; i++) {
    let thrown = '';
    try { app.press('a'); } catch (error) { thrown = (error as Error).message; }
    assert.equal(thrown, 'key');
    app.frame();
  }
  assert.deepEqual(log, ['key', 'outer', 'key', 'outer']);
  log.length = 0;
  requestAnimationFrame(bad('first')); requestAnimationFrame(() => log.push('second'));
  let thrown = '';
  try { app.frame(); } catch (error) { thrown = (error as Error).message; }
  assert.equal(thrown, 'first');
  assert.deepEqual(log, ['first', 'second']);
  app.frame();
  assert.equal(app.stopped, false);
  app.dispose();
}

// A computed that reads signals, itself read by an effect and by a list (its empty view is one).
function computedReads(): void {
  const n = signal(1), seen: number[] = [], items = signal<number[]>([]);
  const app = Host.renderNativeTest(() => {
    const double = computed(() => n.value * 2);
    effect(() => { seen.push(double.value); });
    return VirtualList({ get each() { return items.value; }, size: 20, empty: View({ ref: mark('empty') }), children: (x: number) => View({ ref: mark('row' + computed(() => x + double.value).value) }) });
  }, { width: 400, height: 300 });
  app.frame();
  assert.equal(els.has('empty'), true);
  n.value = 2; items.value = [1]; app.frame();
  assert.deepEqual(seen, [2, 4]);
  assert.equal(els.has('row5'), true);
  app.dispose();
}

// A removed row gives up the focus: the keyboard's goes to the row now at its place.
function removedRow(): void {
  const items = signal<number[]>([1, 2, 3]), focused: number[] = [];
  const app = Host.renderNativeTest(() => VirtualList({ get each() { return items.value; }, size: 20, by: (x: number) => x,
    children: (x: number) => View({ ref: mark('item' + x), tabIndex: 0, onFocus: () => focused.push(x) }) }), { width: 400, height: 300 });
  app.frame();
  (els.get('item2') as Element).focus(); app.frame();
  items.value = [1, 3]; app.frame();
  assert.deepEqual(focused, [2, 3]);
  app.dispose();
}
