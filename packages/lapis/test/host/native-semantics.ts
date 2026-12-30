// What a native window tells a screen reader, and what takes the keyboard, as its tree changes; platformTree() is what the platform was sent.
import { Show, a11y, type Child, type Element } from '@lapisui/core';
import { View, Text, Button, nativeNode, signal, Host, InputHost } from './native-components-fixture.js';
import { defer } from '../../src/signals/index.js';
import * as assert from './native-assert.js';

const both = (app: ReturnType<typeof Host.renderNativeTest>): string => {
  app.frame();
  assert.equal(app.platformTree(), Host.accessibility().tree());
  return app.platformTree();
};
const shows = (app: ReturnType<typeof Host.renderNativeTest>, text: string, yes = true): void => {
  const tree = both(app);
  if (tree.includes(text) !== yes) throw new Error((yes ? "missing " : "still there: ") + text + " in\n" + tree);
};

export const semantics: Record<string, () => void | Promise<void>> = {
  'the platform tree: a span with a handler is a node of its own': spans,
  'the platform tree: reading it between two frames takes nothing from the platform': reading,
  'the platform tree: a name goes with the element it is taken from': references,
  'the platform tree: a paragraph that changes and goes in one frame leaves nothing behind': gone,
  'a hidden parent hides its children from the keyboard and the platform tree': hidden,
  'the root of a window may become several elements when it is refreshed': roots,
};
/** A span with a handler can be found by itself. */
function spans(): void {
  const on = signal(true), handler = (): void => {};
  const click = (element: Element): void => { element.addEventListener('click', handler); defer(() => element.removeEventListener('click', handler)); };
  const app = Host.renderNativeTest(() => Text({ children: ['a ', Text({ get use() { return on.value ? [click] : []; }, children: 'b' }), ' c'] }), { width: 300, height: 100 });
  app.enableAccessibility(); app.frame();
  shows(app, '"b"');
  on.value = false; shows(app, '"b"', false); shows(app, '"a b c"');
  on.value = true; shows(app, '"b"');
  app.dispose();
}
/** Reading the tree between two frames takes nothing from the platform. */
function reading(): void {
  const label = signal('one');
  const app = Host.renderNativeTest(() => Button({ use: a11y({ get label() { return label.value; } }), children: 'x' }), { width: 300, height: 100 });
  app.enableAccessibility(); app.frame();
  shows(app, '"one"');
  label.value = 'two';
  assert.ok(Host.accessibility().ariaTree().includes('two')); assert.ok(Host.accessibility().tree().includes('two'));
  shows(app, '"two"');
  app.dispose();
}
/** A name goes with the element it is taken from, and comes back with the next one of that id. It has no text and another parent: those would have it looked at again anyway. */
function references(): void {
  const on = signal(true); let button: Element | undefined;
  const app = Host.renderNativeTest(() => View({ children: [
    View({ children: Button({ ref: (el: Element | undefined) => { button = el; }, use: a11y({ labelledBy: 'name' }), children: 'own' }) }),
    View({ children: Show({ get when() { return on.value; }, children: () => View({ children: View({ id: 'name', use: a11y({ label: 'other' }) }) }) }) }),
  ] }), { width: 300, height: 100 });
  app.enableAccessibility(); app.frame();
  assert.ok(button !== undefined);
  const named = (name: string, yes = true): void => shows(app, 'Button "' + name + '"', yes);
  named('other');
  on.value = false; named('other', false);
  on.value = true; named('other');
  app.dispose();
}
/** visibility: hidden is inherited: neither the element nor what is in it takes the focus or is read. */
function hidden(): void {
  const off = signal(false), els = new Map<string, Element | undefined>();
  const button = (name: string): Child => Button({ ref: (el: Element | undefined) => { els.set(name, el); }, children: name });
  const app = Host.renderNativeTest(() => View({ children: [
    button('first'), View({ get style() { return { visibility: off.value ? 'hidden' as const : 'visible' as const }; }, children: button('inside') }), button('last'),
  ] }), { width: 300, height: 200 });
  app.enableAccessibility(); app.frame();
  const at = (name: string): number => nativeNode(els.get(name)!);
  shows(app, 'inside');
  off.value = true;
  shows(app, 'inside', false);
  InputHost.focus(at('first'), true); app.tab(); assert.equal(InputHost.activeElement(), at('last'));
  InputHost.focus(at('inside'), true); assert.ok(InputHost.activeElement() !== at('inside'));
  off.value = false; app.frame();
  InputHost.focus(at('first'), true); app.tab(); assert.equal(InputHost.activeElement(), at('inside'));
  app.dispose();
}
/** The root of a window may become several elements when the app is refreshed, and one again. */
async function roots(): Promise<void> {
  let names = ['one'];
  const app = Host.renderNativeTest((): Child => names.map(name => Text({ children: name })), { width: 300, height: 100 });
  app.enableAccessibility(); app.frame();
  for (const next of [['two', 'three'], ['four'], ['five', 'six', 'seven'], [], ['eight']]) {
    names = next; app.refresh(); await Promise.resolve();
    const tree = both(app);
    for (const name of next) shows(app, '"' + name + '"');
    assert.equal(tree.split('Label').length - 1, next.length);
  }
  app.dispose();
}
/** A paragraph whose spans change and that is removed before the frame that would have read them. */
function gone(): void {
  const on = signal(true), tail = signal(true), handler = (): void => {};
  const click = (element: Element): void => { element.addEventListener('click', handler); defer(() => element.removeEventListener('click', handler)); };
  const app = Host.renderNativeTest(() => View({ children: Show({ get when() { return on.value; }, children: () => Text({ children: [
    Text({ use: click, children: 'go' }), Show({ get when() { return tail.value; }, children: () => Text({ children: 'tail' }) })] }) }) }), { width: 300, height: 100 });
  app.enableAccessibility(); app.frame();
  shows(app, 'tail');
  tail.value = false; on.value = false;
  shows(app, 'tail', false); shows(app, '"go"', false);
  app.dispose();
}
