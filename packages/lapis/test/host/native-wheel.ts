// A trackpad stream that a wheel listener is asked about: the scroller is let go when the fingers are, whatever the listener does.
import { Scroll, View } from '../../src/index.js';
import { renderNativeTest } from '../../src/testing.js';
import { motionValue } from '../../src/motion/values.js';
import type { NativeElement } from '../../src/native.js';
import type { Element } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';
import type { Cases } from './native-cases.js';

const nodeOf = (e: Element): number => (e as NativeElement).node;

function letGo(): void {
  for (const prevented of ['', 'end', 'cancel']) {
    const y = motionValue(0), phases: string[] = [];
    let list: Element | undefined;
    const app = renderNativeTest(() => View({
      style: { width: 100, height: 100 },
      onWheel: e => { phases.push(e.phase); if (e.phase === prevented) e.preventDefault(); },
      children: Scroll({ ref: (el: Element) => { list = el; }, scrollY: y, style: { width: 100, height: 100 }, children: View({ style: { width: 100, height: 1000, flexShrink: 0 } }) }),
    }), { width: 100, height: 100 });
    app.frame();
    app.move(50, 50);
    app.wheel(0, 30, 1);
    app.wheel(0, 30, 2);
    app.frame();
    app.frame();
    assert.equal(app.scrollY(nodeOf(list!)), 60);
    y.set(5);
    app.frame();
    app.frame();
    assert.equal(app.scrollY(nodeOf(list!)), 60, 'the fingers hold it');
    app.wheel(0, 0, prevented === 'cancel' ? 6 : 3);
    app.frame();
    y.set(5);
    app.frame();
    app.frame();
    assert.equal(app.scrollY(nodeOf(list!)), 5, 'let go: ' + prevented);
    assert.equal(phases.join(), 'begin,update,' + (prevented === 'cancel' ? 'cancel' : 'end'));
    app.dispose();
  }
}

export const wheels: Cases = {
  'a wheel listener does not keep the scroller held once the fingers are lifted': letGo,
};
