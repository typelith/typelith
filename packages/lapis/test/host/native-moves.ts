// `translateX` / `translateY` bound to a value: the compositor moves the element, and nothing is rendered or laid out for it.
import { View, a11y, ref } from '../../src/index.js';
import { motionValue } from '../../src/motion.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import type { ViewElement } from '../../src/dom/dom-types.js';

function same(actual: unknown, wanted: unknown, what: string): void {
  const a = JSON.stringify(actual), b = JSON.stringify(wanted);
  if (a !== b) throw new Error(what + ': ' + a + ', not ' + b);
}

export function run(): void {
  const x = motionValue(0), y = motionValue(0), log: string[] = [];
  const panel = ref<ViewElement>(), button = ref<ViewElement>();
  const app = renderNativeTest(() => View({
    style: { width: 200, height: 200 },
    children: View({
      ref: panel, style: { position: 'absolute', left: 10, top: 10, width: 60, height: 40, translateX: x, translateY: y },
      children: View({
        ref: button, style: { position: 'absolute', left: 5, top: 5, width: 20, height: 20 },
        onClick: () => { log.push('click'); }, onPointerEnter: () => { log.push('enter'); }, onPointerLeave: () => { log.push('leave'); },
      }),
    }),
  }), { width: 200, height: 200 });
  const at = (element: ViewElement): number[] => { const r = element.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
  app.frame(16);
  same([at(panel.value!), at(button.value!)], [[10, 10, 60, 40], [15, 15, 20, 20]], 'before');
  x.set(100); y.set(120);
  app.frame(16);
  same([at(panel.value!), at(button.value!)], [[110, 130, 60, 40], [115, 135, 20, 20]], 'moved, with what is in it');
  app.click(20, 20); app.frame(16);
  same(log, [], 'nothing is where it was');
  app.move(120, 140); app.click(120, 140); app.frame(16);
  same(log, ['enter', 'click'], 'where it is shown');
  x.set(0); y.set(0);
  app.frame(16);
  same([at(panel.value!), app.hitTest(20, 20) === button.value], [[10, 10, 60, 40], true], 'back');
  app.dispose();
  reader();
}

// The screen reader has the element, and what is in it, where they are shown.
function reader(): void {
  const y = motionValue(0);
  const app = renderNativeTest(() => View({
    style: { width: 200, height: 200 },
    children: View({
      use: a11y({ role: 'group', label: 'Panel' }), style: { position: 'absolute', left: 10, top: 10, width: 60, height: 40, translateY: y },
      children: View({ use: a11y({ role: 'button', label: 'Save' }), style: { position: 'absolute', left: 5, top: 5, width: 20, height: 20 } }),
    }),
  }), { width: 200, height: 200 });
  const boxes = (): string[] => app.platformTree(true).split('\n').filter(line => line.includes('Panel') || line.includes('Save')).map(line => line.split('@')[1]!);
  app.enableAccessibility();
  app.frame(16); app.frame(16);
  same(boxes(), ['10,10 60x40', '15,15 20x20'], 'for the reader, before');
  void y.animateTo(120, { type: 'tween', duration: 0.2 });
  for (let i = 0; i < 20; i++) app.frame(16);
  same(boxes(), ['10,130 60x40', '15,135 20x20'], 'for the reader, after the animation');
  app.dispose();
}
