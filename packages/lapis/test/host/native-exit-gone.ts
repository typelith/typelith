// Content that leaves gives up the focus, and what hears of that may take the content away at once: nothing is left to animate out.
import { Button, Show, Text, View } from './fixture.js';
import { nativeNode } from '../../src/native.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import { Scope, signal } from '../../src/signals/index.js';
import { inputState } from '../../src/host/input/input.js';
import type { Element } from '../../src/dom/dom-types.js';

function ok(value: boolean, what: string): void { if (!value) throw new Error(what); }
export function run(): void {
  const on = signal(true), log: string[] = [];
  let first: Element | undefined;
  const app = renderNativeTest(() => View({ children: [Show({ get when() { return on.value; }, children: () => {
    const own = Scope.current()!;
    return View({ children: [
      Button({ ref: (e: Element | undefined) => { if (e) first = e; }, onBlur: () => { log.push('left'); void own.disposeSync(); }, children: 'a' }), Text({ children: 'b' }), View({ children: Text({ children: 'c' }) }),
    ] });
  } }), Text({ children: 'after' })] }), { width: 200, height: 200 });
  app.frame(16);
  first!.focus();
  ok(inputState().focus === nativeNode(first!), 'focused');
  on.value = false; app.frame(16); app.frame(16);
  ok(log.join() === 'left' && inputState().focus === 0, 'it heard once that the focus left: ' + log.join());
  on.value = true; app.frame(16); app.frame(16);
  first!.focus(); ok(inputState().focus === nativeNode(first!), 'shown again');
  app.dispose();
}
