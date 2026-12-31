// Anchored overlays placed by the compositor (Rust anchor.rs): the side they report, their arrows, and targets that are rectangles.
import { View, Text, Popover, nativeNode, Host, getNativeHost, signal } from './native-components-fixture.js';
import { Scroll, Show } from '../../src/index.js';
import { screenPos } from '../../src/host/window/geometry.js';
import { anchor } from '../../../lapis-primitives/src/components/behaviors.js';
import type { Element } from '../../src/dom/dom-types.js';
import { defer } from '../../src/signals/index.js';
import * as assert from './native-assert.js';
function run(): void {
const h = getNativeHost();
const els = new Map<string, Element | undefined>();
const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
const node = (name: string): number => nativeNode(els.get(name)!);
const at = (name: string): number[] => [h.anchoredAt(node(name), 0), h.anchoredAt(node(name), 1)];
const sides: string[] = [], flipped: number[] = [];
const caret = { x: 200, y: 100, width: 0, height: 20 };
const low = { x: 20, y: 280, width: 10, height: 10 };
const app = Host.renderNativeTest(() => View({ style: { width: 400, height: 300 }, children: [
  Scroll({ ref: mark('scroll'), style: { position: 'absolute', left: 0, top: 0, width: 400, height: 300 }, children: View({ style: { height: 900 }, children:
    Popover({ defaultOpen: true, get children() { return [
      Popover.Trigger({ ref: mark('trigger'), style: { position: 'absolute', left: 100, top: 200, width: 80, height: 20 }, children: 'trigger' }),
      Popover.Content({ ref: mark('pop'), placement: 'top', style: { width: 100, height: 40 }, children: Popover.Arrow({ ref: mark('arrow'), style: { width: 8, height: 8 } }) }),
    ]; } }) }) }),
  View({ ref: mark('spy'), use: anchor(() => els.get('trigger'), { placement: 'top', onSideChange: side => { sides.push(side); } }), style: { width: 100, height: 40 } }),
  View({ ref: mark('caret'), use: anchor({ getBoundingClientRect: () => caret }), style: { width: 60, height: 30 } }),
  View({ ref: mark('word'), use: anchor(() => {
    const context = els.get('trigger');
    return context && { contextElement: context, getBoundingClientRect: () => { const box = context.getBoundingClientRect(); return { x: box.x + 10, y: box.y, width: 10, height: 20 }; } };
  }), style: { width: 60, height: 30 } }),
  View({ ref: mark('low'), use: anchor({ getBoundingClientRect: () => low }, { onSideChange: side => { if (side === 'top') flipped.push(h.framesDone()); } }), style: { width: 60, height: 30 } }),
] }), { width: 400, height: 300 });
const start = h.framesDone();
app.frame();
// The first frame is already styled for the side its overlay is on.
assert.deepEqual(flipped, [start]); assert.deepEqual(at('low'), [20, 280 - 4 - 30]);
assert.deepEqual(at('pop'), [90, 156]); assert.deepEqual(at('arrow'), [136, 192]);
app.frame(); app.frame();
assert.equal(flipped.length, 1); assert.equal(sides.length, 0);
assert.equal(Host.getAttribute(node('pop'), 'data-side'), 'top');
assert.equal(Host.getAttribute(node('pop'), 'data-align'), 'center');
// A rectangle: follows its values, and the scroll of its context element without a new layout.
assert.deepEqual(at('caret'), [200, 124]); assert.deepEqual(at('word'), [110, 224]);
caret.x = 210; app.frame(); assert.deepEqual(at('caret'), [210, 124]);
Host.scrollTo(node('scroll'), { top: 100 }); app.frame();
assert.deepEqual(at('word'), [110, 124]); assert.deepEqual(at('caret'), [210, 124]);
assert.deepEqual(at('pop'), [90, 56]); assert.deepEqual(at('arrow'), [136, 92]);
// Room above the trigger (y = 40) is 28: below, the arrow on the other edge in the same frame, one call.
Host.scrollTo(node('scroll'), { top: 160 }); app.frame();
assert.deepEqual(at('pop'), [90, 64]); assert.deepEqual(at('arrow'), [136, 60]);
app.frame(); app.frame();
assert.equal(Host.getAttribute(node('pop'), 'data-side'), 'bottom'); assert.deepEqual(sides, ['bottom']);
Host.scrollTo(node('scroll'), { top: 170 }); app.frame(); app.frame();
assert.deepEqual(at('arrow'), [136, 50]); assert.deepEqual(sides, ['bottom']);
Host.scrollTo(node('scroll'), { top: 0 }); app.frame(); app.frame();
assert.equal(Host.getAttribute(node('pop'), 'data-side'), 'top'); assert.deepEqual(sides, ['bottom', 'top']);
app.stop();
}
// `fit`: the content is as long as the room allows and its children scroll in it; the arrow stays out of the scroller.
function fit(): void {
  const els = new Map<string, Element | undefined>();
  const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
  const node = (name: string): number => nativeNode(els.get(name)!), h = getNativeHost();
  const box = (name: string): number[] => { const r = els.get(name)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
  const app = Host.renderNativeTest(() => View({ style: { width: 400, height: 300 }, children:
    Scroll({ ref: mark('scroll'), style: { position: 'absolute', left: 0, top: 0, width: 400, height: 300 }, children: View({ style: { height: 900 }, children:
      Popover({ defaultOpen: true, get children() { return [
        Popover.Trigger({ ref: mark('trigger'), style: { position: 'absolute', left: 100, top: 200, width: 80, height: 20 }, children: 'trigger' }),
        Popover.Content({ ref: mark('pop'), placement: 'bottom', fit: true, style: { width: 100 }, children: [
          Popover.Arrow({ ref: mark('arrow'), style: { width: 8, height: 8 } }),
          View({ ref: mark('tall'), style: { height: 480 } }), View({ ref: mark('last'), style: { height: 20 } }),
        ] }),
      ]; } }) }) }) }), { width: 400, height: 300 });
  app.frame();
  // 68 below, 188 above: too long for both, so above from the first frame on.
  assert.deepEqual(box('pop'), [90, 8, 100, 188]); assert.deepEqual([h.anchoredAt(node('arrow'), 0), h.anchoredAt(node('arrow'), 1)], [136, 192]);
  assert.equal(Host.getAttribute(node('pop'), 'data-side'), 'top'); assert.equal(box('tall')[3], 480);
  assert.equal(app.hitTest(140, 198), els.get('arrow')); assert.equal(app.hitTest(100, 100), els.get('tall'));
  Host.scrollIntoView(node('last')); app.frame(); app.frame();
  assert.deepEqual(box('last'), [90, 176, 100, 20]); assert.equal(h.anchoredAt(node('trigger'), 1), 200);
  // Scrolling moves it with the trigger; the new limit comes once the scroll has stopped.
  for (const top of [10, 20, 30]) { Host.scrollTo(node('scroll'), { top }); app.frame(); assert.equal(box('pop')[3], 188); assert.equal(box('pop')[1], 8 - top); }
  app.frame(); assert.equal(box('pop')[3], 188);
  app.frame(); assert.deepEqual(box('pop'), [90, 8, 100, 158]);
  // A taller window: 200 below, at once.
  app.setViewport(400, 402); app.frame();
  assert.equal(box('pop')[3], 200);
  app.frame(); app.frame();
  assert.deepEqual(box('pop'), [90, 194, 100, 200]); assert.equal(Host.getAttribute(node('pop'), 'data-side'), 'bottom');
  app.stop();
}
// A selection made by touch inside a `fit` overlay: its handles and bar are laid out after the limit is set, and neither moves the other.
async function fitSelection(): Promise<void> {
  const els = new Map<string, Element | undefined>();
  const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
  const node = (name: string): number => nativeNode(els.get(name)!);
  const box = (name: string): number[] => { const r = els.get(name)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
  const app = Host.renderNativeTest(() => View({ style: { width: 400, height: 500 }, children:
    Scroll({ ref: mark('scroll'), style: { position: 'absolute', left: 0, top: 0, width: 400, height: 500 }, children: View({ style: { height: 1200 }, children:
      Popover({ defaultOpen: true, get children() { return [
        Popover.Trigger({ ref: mark('trigger'), style: { position: 'absolute', left: 100, top: 200, width: 80, height: 20 }, children: 'trigger' }),
        Popover.Content({ ref: mark('pop'), placement: 'bottom', fit: true, style: { width: 200 }, children: [
          Text({ ref: mark('text'), style: { fontSize: 16, lineHeight: 24 }, children: 'alpha beta' }), View({ style: { height: 480 } }),
        ] }),
      ]; } }) }) }) }), { width: 400, height: 300 });
  /** The top of the handle at the start of the selection: the bottom of its line. The handles are 48 by 48, in the last node of a layer. */
  const handle = (): number => {
    for (let layer = Host.firstChildOf(app.root); layer !== 0; layer = Host.nextSiblingOf(layer)) {
      let last = 0;
      for (let c = Host.firstChildOf(layer); c !== 0; c = Host.nextSiblingOf(c)) last = c;
      const knob = last === 0 ? 0 : Host.firstChildOf(last);
      if (knob !== 0 && Host.nodeW(knob) === 48 && Host.nodeH(knob) === 48) return screenPos(knob, 1);
    }
    return -1;
  };
  app.frame(); app.frame();
  assert.deepEqual(box('pop'), [40, 8, 200, 188]);
  app.touch(1, 60, 20); app.frame(16); await app.waitIoAsync(560); app.frame(16); app.frame(16);
  assert.equal(Host.getSelection().toString(), 'alpha'); assert.equal(handle(), 32);
  app.touch(3, 60, 20); app.advance(320);
  assert.deepEqual(box('pop'), [40, 8, 200, 188]); assert.equal(handle(), 32);
  // Another side and another limit at once. The compositor moved the overlay: the handle is laid out at the text in the next frame.
  app.setViewport(400, 500); app.frame();
  assert.deepEqual(box('pop'), [40, 224, 200, 268]);
  app.frame();
  assert.deepEqual(box('pop'), [40, 224, 200, 268]); assert.equal(handle(), 248);
  // A scroll moves both; the limit comes once it has stopped.
  Host.scrollTo(node('scroll'), { top: 10 }); app.frame();
  assert.deepEqual(box('pop'), [40, 214, 200, 268]);
  app.frame();
  assert.deepEqual(box('pop'), [40, 214, 200, 268]); assert.equal(handle(), 238);
  app.frame();
  assert.deepEqual(box('pop'), [40, 214, 200, 278]); assert.equal(handle(), 238);
  assert.equal(Host.getSelection().toString(), 'alpha');
  app.stop();
}
// An overlay whose anchor ends while a part of it is still leaving stays where it is until it is removed.
function leavingOverlay(): void {
  const els = new Map<string, Element | undefined>(), open = signal(true), h = getNativeHost();
  const mark = (name: string) => (el: Element | undefined): void => { if (el) els.set(name, el); };
  const node = (name: string): number => nativeNode(els.get(name)!);
  const app = Host.renderNativeTest(() => View({ style: { width: 400, height: 300 }, children: [
    View({ ref: mark('target'), style: { position: 'absolute', left: 100, top: 100, width: 80, height: 20 } }),
    Show({ get when() { return open.value; }, children: () => View({ ref: mark('pop'), style: { width: 60, height: 30 },
      use: [anchor(() => els.get('target')), () => { defer(() => new Promise<void>(() => {})); }] }) }),
  ] }), { width: 400, height: 300 });
  const at = (): number[] => [h.anchoredAt(node('pop'), 0), h.anchoredAt(node('pop'), 1)];
  app.frame(); assert.deepEqual(at(), [100, 124]);
  open.value = false; app.frame(); app.frame();
  assert.equal(Host.isValid(node('pop')), true); assert.deepEqual(at(), [100, 124]);
  app.stop();
}
run();
fit();
leavingOverlay();
void fitSelection().then(() => { console.log('native anchor passed'); });
