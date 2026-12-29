// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { Document, Node } from './dom-fixture.mjs';
import { render, VirtualList, RecycleList, Text, Input, ref, exit } from '../../dist/index.js';
import { Fragment } from '../../dist/jsx-runtime.js';
import { tracked } from '../../dist/signals/tracked.js';
import { signal } from '../../dist/signals/index.js';
// App has no finishExits: plain apps wait for promise-driven exits by draining microtasks.
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const descendants = node => node.childNodes.flatMap(child => [child, ...descendants(child)]);
const texts = doc => descendants(doc.body).filter(node => node.tag === 'span');
function document() {
  const doc = new Document(); let notify;
  const frames = [];
  doc.defaultView.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
  doc.defaultView.ResizeObserver = class { constructor(fn) { notify = fn; } observe() {} unobserve() {} disconnect() {} };
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const node = create(tag);
    node.getBoundingClientRect = () => { const horizontal = node.attributes.has('horizontal'); const size = node.size ?? (node.style.overflow === 'auto' ? { width: horizontal ? 30 : 100, height: horizontal ? 100 : 30 } : { width: 0, height: 0 }); return { ...size, x: 0, y: 0, top: 0, left: 0, right: size.width, bottom: size.height, toJSON() { return this; } }; };
    return node;
  };
  return { doc, resize(node, width, height) { node.size = { width, height }; for (const frame of frames.splice(0)) frame(1); notify([{ target: node, contentRect: node.getBoundingClientRect() }]); } };
}
test('web list shares windows/positioning, suppresses browser anchoring, measures rows and pins focus', async () => {
  const { doc, resize } = document(), list = ref(), values = tracked.Array(Array.from({ length: 20 }, (_, id) => ({ id })));
  const app = render(() => VirtualList({ each: values, by: x => x.id, estimateSize: 10, ref: list, children: x => Input({ id: String(x.id) }) }), doc.body);
  const input = id => descendants(doc.body).find(node => node.tag === 'input' && node.attributes.get('id') === String(id));
  assert.equal(list.value.style.overflowAnchor, 'none'); assert.equal(list.value.style.overflow, 'auto');
  const focused = input(1); focused.focus(); list.value.scrollToIndex(10); assert.equal(input(1), focused);
  values.splice(1, 1); await Promise.resolve(); await flush(); assert.equal(input(1), undefined); assert.notEqual(doc.activeElement, focused);
  const first = input(10).parentNode; resize(first, 100, 25); assert.equal(input(12), undefined);
  resize(list.value, 100, 50); assert.ok(input(12));
  await app[Symbol.asyncDispose](); assert.equal(list.value, undefined);
});
test('web recycling preserves actual DOM bindings, horizontal metrics, and skips exit animations', async () => {
  const { doc } = document(), list = ref(); let made = 0, exits = 0;
  const app = render(() => RecycleList({ each: Array.from({ length: 12 }, (_, id) => ({ id })), size: 10, horizontal: true, ref: list, children: x => {
    made++; return Text({ children: Fragment({ get children() { return String(x.value.id); } }), use: exit(() => { exits++; }) });
  } }), doc.body);
  const initial = texts(doc); assert.deepEqual(initial.map(n => n.textContent), ['0', '1', '2']);
  list.value.scrollToIndex(6); assert.equal(list.value.scrollLeft, 60); assert.equal(made, 3); assert.ok(texts(doc).every(n => initial.includes(n)));
  assert.deepEqual(texts(doc).map(n => n.textContent), ['6', '7', '8']);
  texts(doc)[0].focus(); list.value.scrollToIndex(0); assert.equal(doc.activeElement.textContent, '6');
  doc.activeElement.blur(); app.dispose(); await Promise.resolve(); await flush(); assert.equal(exits, 0);
});

test('web sticky headers use CSS sticky in hit-transparent sections; anchor="end" keeps browser anchoring off', () => {
  const { doc } = document(), list = ref(), field = ref();
  const app = render(() => [
    VirtualList({ each: Array.from({ length: 8 }, (_, id) => ({ id })), size: 10, anchor: 'end', group: x => x.id >> 2, stickyHeaders: true, header: key => Text({ id: 'h' + key, children: 'g' + key }), ref: list, children: x => Text({ children: String(x.id) }) }),
    Input({ ref: field, style: { fieldSizing: 'content', overflowAnchor: 'end' } }),
  ], doc.body);
  // anchor="end" starts at the bottom, so the last group's header (estimated 32px + 4 rows) is the pinned one.
  const header = descendants(doc.body).find(node => node.attributes?.get('id') === 'h1'), inner = header.parentNode, section = inner.parentNode;
  assert.deepEqual([inner.style.position, inner.style.top, inner.style.pointerEvents], ['sticky', '0px', 'auto']);
  assert.deepEqual([section.style.position, section.style.height, section.style.zIndex, section.style.pointerEvents], ['absolute', '72px', '1', 'none']);
  assert.equal(list.value.style.overflowAnchor, 'none');
  assert.deepEqual([field.value.style.fieldSizing, field.value.style.overflowAnchor], ['content', 'auto']);
  app.dispose();
});
