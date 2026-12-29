// The primitives on the native host (compiled by lith with the `lith` condition): the new components mount and the #carousel / #mask native
// entries are the ones linked (no embla / maskito code, which the native build could not resolve).
import { View, Text } from '../../src/index.js';
import { Select, Accordion, Slider } from '../../../lapis-primitives/src/components/index.js';
import { snapOffsets } from '../../../lapis-primitives/src/ecosystem/carousel.js';
import { conform, applyMask } from '../../../lapis-primitives/src/ecosystem/mask.js';
import * as Host from '../../src/host/testing/probe.js';
import type { Element } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';
function run(): void {
const els = new Map<string, Element | undefined>();
const mark = (name: string) => (el: Element | undefined): void => { els.set(name, el); };
const chosen: string[] = [];
const app = Host.renderNativeTest(() => View({ style: { width: 400, height: 300 }, children: [
  Select({ onValueChange: v => { chosen.push(v); }, children: [
    Select.Trigger({ ref: mark('trigger'), style: { position: 'absolute', left: 10, top: 200, width: 80, height: 20 }, children: Select.Value({ placeholder: 'Pick' }) }),
    Select.Content({ ref: mark('list'), style: { width: 80 }, children: [Select.Item({ value: 'a', style: { height: 20 }, children: 'A' }), Select.Item({ ref: mark('b'), value: 'b', style: { height: 20 }, children: 'B' })] }),
  ] }),
  Accordion({ type: 'single', collapsible: true, children: Accordion.Item({ value: 'x', children: [Accordion.Trigger({ ref: mark('acc'), children: 'x' }), Accordion.Content({ ref: mark('panel'), children: Text({ children: 'body' }) })] }) }),
  Slider({ defaultValue: 5, max: 10, children: Slider.Thumb({ ref: mark('thumb') }) }),
] }), { width: 400, height: 300 });
app.frame(); app.frame();
assert.equal(snapOffsets([{ start: 0, size: 100 }, { start: 100, size: 100 }], 100, { align: 'start' }).length, 2);
assert.equal(conform('123', ['(', /\d/, /\d/, ')', /\d/], 3).value, '(12)3');
assert.equal(applyMask({ mask: /^\d*$/ }, { value: '1', selection: [1, 1] }, { value: '1x', selection: [2, 2] }).value, '1');
app.stop();
}
run();
console.log('native primitives passed');
