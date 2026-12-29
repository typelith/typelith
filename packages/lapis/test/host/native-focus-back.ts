// A page of a stack that is shown again gets its focus back; a text field only when the last input was a key, or a touch would bring up the keyboard.
import { Input, NavigationStack, View } from '../../src/index.js';
import { tracked } from '../../src/signals/tracked.js';
import { nativeNode } from '../../src/native.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import type { Element } from '../../src/dom/dom-types.js';
import { inputState } from '../../src/host/input/input.js';

async function flush(): Promise<void> { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function ok(value: boolean, what: string): void { if (!value) throw new Error(what); }

async function goAndBack(field: boolean, last: 'touch' | 'click' | 'key'): Promise<void> {
  const pages = tracked.Array(['a']), els = new Map<string, Element>();
  const keep = (name: string) => (e: Element | undefined): void => { if (e) els.set(name, e); };
  const app = renderNativeTest(() => NavigationStack({ entries: pages, scene: NavigationStack.Single, children: id => id === 'b' ? View({ style: { width: 200, height: 200 } })
    : field ? Input({ ref: keep('it'), style: { width: 100, height: 40 }, value: 'x' }) : View({ ref: keep('it'), tabIndex: 0, style: { width: 100, height: 40 } }) }), { width: 200, height: 200 });
  app.frame(16);
  const node = nativeNode(els.get('it')!), what = (field ? 'a field, ' : 'a box, ') + last;
  app.click(20, 20); app.frame(16); ok(inputState().focus === node, what + ': it is focused');
  pages.push('b'); await flush(); app.frame(16); ok(inputState().focus === 0, what + ': covered, without the focus');
  if (last === 'key') app.press('ArrowDown');
  else if (last === 'touch') { app.touch(1, 150, 150); app.frame(16); app.touch(3, 150, 150); }
  else app.click(150, 150);
  app.frame(16);
  pages.pop(); await flush(); app.frame(16);
  ok((inputState().focus === node) === (!field || last === 'key'), what + ': the focus is at ' + inputState().focus + ' of ' + node);
  app.dispose();
}
export async function run(): Promise<void> {
  for (const field of [false, true]) for (const last of ['touch', 'click', 'key'] as const) await goAndBack(field, last);
}
