import { a11y } from '@lapisui/core';
import { View, Button, nativeNode, signal, Dialog, Host, InputHost } from './native-components-fixture.js';
import type { Element } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';

const els = new Map<string, Element | undefined>();
const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
const node = (name: string): number => nativeNode(els.get(name)!);

export function run(): void {
  const open = signal(true), later = signal(false), log: string[] = [];
  const app = Host.renderNativeTest(() => View({ use: a11y({ get hidden() { return later.value; } }), children: [
    Button({ ref: mark('page'), onClick: () => log.push('page'), children: 'page' }),
    Dialog({ get open() { return open.value; }, onOpenChange: value => { open.value = value; }, get children() { return Dialog.Portal({ children:
      Dialog.Popup({ children: [Button({ ref: mark('ok'), onClick: () => log.push('ok'), children: 'ok' }), Button({ ref: mark('no'), children: 'no' })] }) }); } }),
  ] }), { width: 400, height: 300 });
  app.enableAccessibility();
  app.frame(); app.frame();
  const page = Host.parentOf(node('page'));
  for (const back of [false, true]) for (let i = 0; i < 3; i++) { app.tab(back); assert.ok(InputHost.activeElement() !== node('page')); }
  InputHost.focus(node('page'), true); assert.ok(InputHost.activeElement() !== node('page'));
  app.press('Enter');
  assert.ok(!log.includes('page'));
  assert.equal(InputHost.filterHit(node('page')), 0);
  assert.ok(!app.platformTree().includes('page')); assert.ok(app.platformTree().includes('ok'));
  // the page's own aria-hidden is the author's, before, during and after the modal
  assert.equal(String(Host.getAttribute(page, 'aria-hidden')), 'false');
  later.value = true;
  open.value = false; app.frame(); app.frame();
  assert.equal(String(Host.getAttribute(page, 'aria-hidden')), 'true');
  later.value = false; app.frame();
  assert.ok(app.platformTree().includes('page'));
  app.tab(); assert.equal(InputHost.activeElement(), node('page'));
  app.press('Enter'); assert.equal(log[log.length - 1], 'page');
  app.dispose();
}
