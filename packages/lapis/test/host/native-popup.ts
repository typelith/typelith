import { View, contextMenu, haptic, setMenuBar, supportsHaptic, supportsMenuBar, type MouseEvent } from '../../src/index.js';
import { Button } from '@lapisui/primitives';
import { type NativeHost } from '../../src/native.js';
import type { Element } from '../../src/dom/dom-types.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import { deepEqual, equal } from './native-assert.js';

export function run(): void {
  let target: Element | undefined;
  let host: NativeHost | undefined;
  const seen: number[] = [];
  const app = renderNativeTest(() => View({style:{width:300,height:200},children:Button({
    ref: value => { target = value; },
    style:{position:'absolute',left:30,top:40,width:80,height:32},
    children:'Open',
    use: [contextMenu({ onOpen: point => {
      const event = point.event as MouseEvent;
      seen.push(event.button,event.clientX,event.clientY);
      equal(supportsHaptic(), false);
      equal(supportsMenuBar(), false);
      haptic('success');
      setMenuBar([], () => { throw new Error('unexpected selection'); })();
    } })],
  })}), {width:300,height:200});
  host = (target as import('../../src/native.js').NativeElement).host;
  app.frame();
  app.frame();
  target!.focus();
  app.press('ContextMenu');
  app.press('F10',1);
  app.contextMenu(35,45);
  deepEqual(seen,[-1,70,56,-1,70,56,2,35,45]);
  // Step mode has no OS window. Refusal must be synchronous so the caller can draw the menu.
  const result = host!.popupMenu([{kind:'submenu',title:'More',items:[
    {kind:'item',id:'open',title:'Open',checked:true},
  ]}],{x:35,y:45});
  equal(result,undefined);
  equal(host!.supportsHaptic, false);
  equal(host!.supportsMenuBar, false);
  host!.haptic('impact-heavy');
  host!.setMenuBar([{kind:'item', id:'save', title:'Save'}], () => { throw new Error('headless menu'); })();
  app.stop();
}
