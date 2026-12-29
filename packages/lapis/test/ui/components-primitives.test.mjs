// @lith-internals
// @lapisui/primitives on the testing host: Select, Accordion, Slider, Sheet, Toaster (typed toasts, promise, stacking, swipe), and
// optional adapters's shared logic (carousel options / snaps, mask pipeline).
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, Text, Input } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import { renderTest } from '../../dist/testing.js';
import { signal } from '../../dist/signals/index.js';
import { Select, Accordion, Slider, Sheet, sheetSettle, toast, toasts, Toaster, confirm, alert, popupMenu } from '../../../lapis-primitives/dist/components/index.js';
import { carousel, checkCarouselOptions, snapOffsets } from '../../../lapis-primitives/dist/ecosystem/carousel.js';
import { conform, applyMask, maskAttachment as mask } from '../../../lapis-primitives/dist/ecosystem/mask.js';
import { emblaOptions } from '../../../lapis-primitives/dist/ecosystem/carousel-web.js';
import { maskitoOptions } from '../../../lapis-primitives/dist/ecosystem/mask-web.js';

const attr = (node, name) => node.element.attributes.get(name);
const active = t => t.window.root.host.active;
const byRole = (t, role) => t.findAll(View).filter(v => attr(v, 'role') === role);

test('Select: combobox trigger opens a listbox on the chosen option, keys and typeahead move, Enter / click choose and close, Escape closes', async () => {
  const log = [];
  const t = renderTest(() => Select({ defaultValue: 'b', onValueChange: v => log.push(v), children: [
    Select.Trigger({ id: 'trigger', children: Select.Value({ id: 'value', placeholder: 'Pick' }) }),
    Select.Content({ id: 'list', children: [
      Select.Item({ value: 'a', children: 'Apple' }), Select.Item({ value: 'b', children: 'Banana' }),
      Select.Item({ value: 'c', disabled: true, children: 'Cherry' }), Select.Item({ value: 'd', textValue: 'Durian', children: Text({ children: 'D!' }) }),
    ] }),
  ] }));
  const trigger = t.find('view', { id: 'trigger' });
  assert.equal(attr(trigger, 'role'), 'combobox'); assert.equal(attr(trigger, 'aria-haspopup'), 'listbox'); assert.equal(attr(trigger, 'aria-expanded'), 'false');
  assert.equal(t.find(Text, { id: 'value' }).text, 'Banana'); // known before the first opening
  trigger.click();
  const list = t.find(View, { id: 'list' }), options = () => byRole(t, 'option');
  t.window.root.host.placeOn(list.element.id, 'top'); assert.equal(attr(list, 'data-side'), 'top');
  assert.equal(attr(list, 'role'), 'listbox'); assert.equal(attr(trigger, 'aria-expanded'), 'true'); assert.equal(attr(trigger, 'aria-controls'), 'list');
  assert.deepEqual(options().map(o => attr(o, 'aria-selected')), ['false', 'true', 'false', 'false']);
  assert.equal(active(t), options()[1].element.id, 'focus starts on the chosen option');
  options()[1].key('ArrowDown'); assert.equal(active(t), options()[3].element.id, 'disabled options are skipped');
  options()[3].key('a'); assert.equal(active(t), options()[0].element.id, 'typeahead');
  options()[0].key('Enter'); assert.deepEqual(log, ['a']); assert.equal(t.findAll(View, { id: 'list' }).length, 0);
  assert.equal(t.find(Text, { id: 'value' }).text, 'Apple'); assert.equal(active(t), trigger.element.id, 'focus returns to the trigger');
  trigger.key('ArrowDown'); assert.equal(t.findAll(View, { id: 'list' }).length, 1);
  options()[2].click(); assert.deepEqual(log, ['a'], 'a disabled option is not chosen');
  options()[3].click(); assert.deepEqual(log, ['a', 'd']); assert.equal(t.find(Text, { id: 'value' }).text, 'Durian');
  trigger.click(); t.find(View, { id: 'list' }).key('Escape'); assert.equal(t.findAll(View, { id: 'list' }).length, 0);
  t.dispose();
  const empty = renderTest(() => Select({ disabled: true, children: [Select.Trigger({ id: 'x', children: Select.Value({ id: 'v', placeholder: 'Pick' }) }), Select.Content({ id: 'l', children: Select.Item({ value: 'a', children: 'A' }) })] }));
  assert.equal(empty.find(Text, { id: 'v' }).text, 'Pick'); assert.equal(attr(empty.find('view', { id: 'x' }), 'data-placeholder'), '');
  empty.find('view', { id: 'x' }).click(); assert.equal(empty.findAll(View, { id: 'l' }).length, 0, 'disabled select does not open');
  empty.dispose();
});

test('Accordion: single (collapsible or locked) and multiple, aria links, roving triggers, keepMounted, controlled value', () => {
  const log = [];
  const items = type => ['one', 'two', 'three'].map(v => Accordion.Item({ value: v, disabled: v === 'three', children: [
    Accordion.Trigger({ id: type + '-' + v, children: v }), Accordion.Content({ id: type + '-panel-' + v, keepMounted: v === 'two', children: Text({ children: v + ' body' }) }),
  ] }));
  const t = renderTest(() => [
    Accordion({ id: 'single', type: 'single', defaultValue: 'one', onValueChange: v => log.push(v), children: items('s') }),
    Accordion({ id: 'multi', type: 'multiple', onValueChange: v => log.push([...v]), children: items('m') }),
  ]);
  const one = t.find('view', { id: 's-one' }), two = t.find('view', { id: 's-two' });
  assert.equal(attr(one, 'aria-expanded'), 'true'); assert.equal(attr(one, 'aria-disabled'), 'true', 'the only open item of a non-collapsible single accordion is locked');
  assert.equal(attr(one, 'aria-controls'), 's-panel-one'); assert.equal(attr(t.find(View, { id: 's-panel-one' }), 'role'), 'region');
  assert.equal(attr(t.find(View, { id: 's-panel-one' }), 'aria-labelledby'), 's-one');
  one.click(); assert.deepEqual(log, [], 'locked item stays open');
  two.click(); assert.deepEqual(log, ['two']); assert.equal(attr(one, 'aria-expanded'), 'false'); assert.equal(t.findAll(View, { id: 's-panel-one' }).length, 0);
  assert.equal(t.find(View, { id: 's-panel-two' }).element.styles.display, undefined);
  one.click(); assert.equal(t.find(View, { id: 's-panel-two' }).element.styles.display, 'none', 'keepMounted panel hides');
  t.find('view', { id: 's-three' }).click(); assert.deepEqual(log, ['two', 'one'], 'disabled item does not toggle');
  one.focus(); one.key('ArrowDown'); assert.equal(active(t), two.element.id); two.key('End'); assert.equal(active(t), two.element.id, 'a disabled trigger is not a stop');
  t.find('view', { id: 'm-one' }).click(); t.find('view', { id: 'm-two' }).click(); t.find('view', { id: 'm-one' }).click();
  assert.deepEqual(log.slice(2), [['one'], ['one', 'two'], ['two']]);
  t.dispose();
  const value = signal(null), c = renderTest(() => Accordion({ type: 'single', collapsible: true, get value() { return value.value; }, onValueChange: v => { value.value = v; }, children: items('c') }));
  c.find('view', { id: 'c-one' }).click(); assert.equal(value.value, 'one'); c.find('view', { id: 'c-one' }).click(); assert.equal(value.value, null, 'collapsible closes again');
  c.dispose();
});

test('Slider: role slider with aria values, keys (step, page, ends), pointer press and drag with commit, snapping and validation', () => {
  const changes = [], commits = [];
  const t = renderTest(() => Slider({ id: 'root', defaultValue: 0.3, min: 0, max: 1, step: 0.1, onValueChange: v => changes.push(v), onValueCommit: v => commits.push(v), children: [
    Slider.Track({ children: Slider.Range({ id: 'range' }) }), Slider.Thumb({ id: 'thumb' }),
  ] }), { sizes: { root: { width: 200, height: 20 } } });
  const thumb = t.find(View, { id: 'thumb' });
  assert.deepEqual(['role', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabIndex'].map(n => attr(thumb, n)), ['slider', '0', '1', '0.3', '0']);
  thumb.key('ArrowRight'); assert.equal(attr(thumb, 'aria-valuenow'), '0.4', 'decimal steps do not drift');
  thumb.key('PageDown'); assert.equal(attr(thumb, 'aria-valuenow'), '0'); thumb.key('End'); assert.equal(attr(thumb, 'aria-valuenow'), '1');
  assert.equal(t.find(View, { id: 'range' }).element.styles.width, '100%');
  const root = t.find(View, { id: 'root' });
  root.pointer('pointerdown', 52, 5); assert.equal(attr(thumb, 'aria-valuenow'), '0.3'); root.pointer('pointermove', 150, 5); root.pointer('pointerup', 150, 5);
  assert.equal(attr(thumb, 'aria-valuenow'), '0.8'); assert.deepEqual(changes, [0.4, 0, 1, 0.3, 0.8]); assert.deepEqual(commits, [0.4, 0, 1, 0.8]);
  root.pointer('pointermove', 10, 5); assert.equal(attr(thumb, 'aria-valuenow'), '0.8', 'moves after release are ignored');
  t.dispose();
  assert.throws(() => renderTest(() => Slider({ min: 5, max: 5, children: Slider.Thumb({}) })), /max must be greater/);
});

test('Sheet: drag past the threshold closes, a short drag settles back, snap points, flings, scrolled content keeps the gesture, not dismissible', () => {
  assert.equal(sheetSettle([1], 1, 0.3, 0, 0.25, true), undefined); assert.equal(sheetSettle([1], 1, 0.2, 0, 0.25, true), 1);
  assert.equal(sheetSettle([0.4, 1], 1, 0.5, 0, 0.25, true), 0.4); assert.equal(sheetSettle([0.4, 1], 1, 0.1, 0.8, 0.25, true), 0.4, 'a fling moves one snap point');
  assert.equal(sheetSettle([0.4, 1], 0.4, 0.05, 0.8, 0.25, true), undefined, 'a fling from the lowest snap closes'); assert.equal(sheetSettle([0.4, 1], 0.4, 0.05, 0.8, 0.25, false), 0.4);
  assert.equal(sheetSettle([0.4, 1], 0.4, -0.1, -0.9, 0.25, true), 1);
  const open = signal(true), drags = [];
  let accept = false;
  const t = renderTest(() => Sheet({ get open() { return open.value; }, onOpenChange: v => { if (accept) open.value = v; }, onDrag: p => drags.push(+p.toFixed(2)), children: [
    Sheet.Portal({children:[Sheet.Popup({ id: 'sheet', children: [Sheet.Title({ children: 'Sheet' }), Button({ children: 'inside' })] })]}),
  ] }), { sizes: { sheet: { width: 300, height: 400 } } });
  const sheet = () => t.find(View, { id: 'sheet' });
  assert.equal(attr(sheet(), 'role'), 'dialog'); assert.equal(attr(sheet(), 'data-direction'), 'bottom');
  sheet().pointer('pointerdown', 10, 100); sheet().pointer('pointermove', 10, 160); assert.equal(sheet().element.styles.translateY, 60); assert.equal(attr(sheet(), 'data-dragging'), '');
  sheet().pointer('pointerup', 10, 160); assert.equal(sheet().element.styles.translateY, 0); assert.equal(open.value, true, 'a short drag settles back');
  sheet().pointer('pointerdown', 10, 100); sheet().pointer('pointermove', 10, 250); sheet().pointer('pointerup', 10, 250);
  assert.equal(sheet().element.styles.translateY, 0, 'controlled dismissal was declined');
  assert.equal(drags.at(-1), 1);
  accept = true;
  sheet().pointer('pointerdown', 10, 100); t.advance(400); sheet().pointer('pointermove', 10, 250); t.advance(400); sheet().pointer('pointerup', 10, 250);
  assert.equal(open.value, false, 'dragged past a quarter closes'); assert.equal(drags.at(-1), 0);
  t.dispose();
  const s = renderTest(() => Sheet({ defaultOpen: true, dismissible: false, children: Sheet.Portal({children:[Sheet.Popup({ id: 'locked', children: 'x' })]}) }), { sizes: { locked: { width: 300, height: 400 } } });
  const locked = s.find(View, { id: 'locked' });
  locked.pointer('pointerdown', 0, 0); s.advance(400); locked.pointer('pointermove', 0, 300); s.advance(400); locked.pointer('pointerup', 0, 300);
  assert.equal(s.findAll(View, { id: 'locked' }).length, 1); locked.key('Escape'); assert.equal(s.findAll(View, { id: 'locked' }).length, 1, 'Escape does not close a non-dismissible drawer');
  s.dispose();
  assert.throws(() => renderTest(() => Sheet({ snapPoints: [0.5, 0.2], children: null })), /snapPoints must ascend/);
});

test('Sheet: it stands at its snap point from the first frame, whoever chooses it, and follows its size and its direction', () => {
  const snap = signal(0.4), direction = signal('bottom'), seen = [];let progress;
  const t = renderTest(() => Sheet({ defaultOpen: true, snapPoints: [0.4, 1], get activeSnapPoint() { return snap.value; }, onActiveSnapPointChange: v => { seen.push(v); snap.value = v; },
    get direction() { return direction.value; }, progress: p => { progress = p; },
    children: Sheet.Portal({ children: [Sheet.Popup({ id: 'sheet', children: 'x' })] }) }), { sizes: { sheet: { width: 300, height: 400 } } });
  const sheet = t.find(View, { id: 'sheet' }), at = () => [sheet.element.styles.translateX ?? 0, sheet.element.styles.translateY ?? 0, progress.peek()];
  assert.deepEqual(at(), [0, 240, 0.4]);
  snap.value = 1; assert.deepEqual(at(), [0, 0, 1]);
  snap.value = 0.4; assert.deepEqual(at(), [0, 240, 0.4]);
  t.window.root.host.setSize(sheet.element.id, 300, 200); assert.deepEqual(at(), [0, 120, 0.4]);
  // the first move of a drag goes on from there
  sheet.pointer('pointerdown', 10, 100); sheet.pointer('pointermove', 10, 90); assert.equal(at()[1], 110);
  t.window.root.host.setSize(sheet.element.id, 300, 400); assert.equal(at()[1], 110, 'the finger has it');
  t.window.root.host.setSize(sheet.element.id, 300, 200); t.advance(400); sheet.pointer('pointerup', 10, 90); assert.deepEqual(at(), [0, 120, 0.4]);
  direction.value = 'right'; assert.deepEqual(at(), [180, 0, 0.4]);
  direction.value = 'top'; assert.deepEqual(at(), [0, -120, 0.4]);
  t.dispose();
});

test('Toaster: typed toasts, error alerts, stacking attributes and expanded state, promise toasts switch in place, swipe dismisses', async () => {
  let toast;
  const t = renderTest(() => (toast = toasts(), Toaster({ id: 'toasts', max: 3, duration: 1000 })));
  const shown = () => t.findAll(View).filter(v => ['status', 'alert'].includes(attr(v, 'role')));
  toast.success('Saved'); toast.error('Failed'); toast.loading('Working');
  assert.deepEqual(shown().map(v => [attr(v, 'role'), attr(v, 'data-type'), attr(v, 'data-index'), attr(v, 'data-front')]),
    [['status', 'success', '2', undefined], ['alert', 'error', '1', undefined], ['status', 'loading', '0', '']]);
  assert.equal(attr(shown()[1], 'aria-live'), 'assertive');
  t.advance(1000); assert.deepEqual(toast.list().map(r => r.type), ['loading'], 'loading stays until replaced');
  const region = t.find(View, { id: 'toasts' });
  assert.equal(attr(region, 'data-expanded'), undefined); region.pointer('pointerenter', 0, 0); assert.equal(attr(region, 'data-expanded'), ''); region.pointer('pointerleave', 0, 0);
  toast.dismiss();
  let resolve; const done = toast.promise(new Promise(r => { resolve = r; }), { loading: 'Uploading', success: v => 'Uploaded ' + v, error: 'Upload failed' });
  assert.deepEqual(toast.list().map(r => [r.message, r.type]), [['Uploading', 'loading']]);
  resolve(3); assert.equal(await done.unwrap(), 3);
  assert.deepEqual(toast.list().map(r => [r.id, r.message, r.type]), [[done.id, 'Uploaded 3', 'success']]);
  const failed = toast.promise(Promise.reject(new Error('x')), { loading: 'L', success: 'S', error: e => 'E ' + e.message });
  await assert.rejects(failed.unwrap(), /x/); assert.equal(toast.list().at(-1).message, 'E x');
  const gone = toast.promise(new Promise(() => undefined), { loading: 'Never', success: 'S', error: 'E' }); gone.dismiss();
  assert.equal(toast.list().some(r => r.id === gone.id), false);
  toast.dismiss();
  toast.show('Swipe me', { duration: Infinity });
  const card = shown()[0];
  card.pointer('pointerdown', 0, 0); card.pointer('pointermove', 60, 0); card.pointer('pointerup', 60, 0);
  assert.equal(toast.list().length, 0, 'a right swipe dismisses');
  t.dispose(); toast.dismiss();
});

test('ecosystem: carousel options and snaps; mask pipeline', () => {
  // Carousel: embla 8 option rules, the option mapping, and the native snap computation.
  assert.throws(() => checkCarouselOptions({ containScroll: true }), /containScroll/); assert.throws(() => carousel({ align: 'middle' }), /align/);
  assert.deepEqual(emblaOptions({ loop: true, containScroll: 'keepSnaps' }), { loop: true, containScroll: 'keepSnaps' });
  const slides = [0, 1, 2, 3].map(i => ({ start: i * 100, size: 100 }));
  assert.deepEqual(snapOffsets(slides, 150, { align: 'start' }), [-0, -100, -200, -250]);
  assert.deepEqual(snapOffsets(slides, 250, { align: 'center' }), [-0, -25, -125, -150]);
  assert.deepEqual(snapOffsets(slides, 350, { align: 'center' }), [-0, -50], 'trimSnaps drops the duplicate end snaps');
  assert.deepEqual(snapOffsets(slides, 350, { align: 'center', containScroll: 'keepSnaps' }), [-0, -0, -50, -50]);
  assert.deepEqual(snapOffsets(slides, 250, { align: 'center', containScroll: false }), [75, -25, -125, -225]);
  // Mask: per-character patterns insert fixed characters; a RegExp mask rejects; processors run around it.
  const phone = ['(', /\d/, /\d/, /\d/, ')', ' ', /\d/, /\d/, /\d/];
  assert.deepEqual(conform('12345', phone, 5), { value: '(123) 45', selection: [8, 8] });
  assert.deepEqual(applyMask({ mask: /^\d*$/ }, { value: '12', selection: [2, 2] }, { value: '12a', selection: [3, 3] }), { value: '12', selection: [2, 2] });
  const upper = { mask: /^[A-Z]*$/, preprocessors: [({ elementState, data }) => ({ elementState, data: data.toUpperCase() })], postprocessors: [s => s] };
  assert.equal(applyMask(upper, { value: 'A', selection: [1, 1] }, { value: 'Ab', selection: [2, 2] }).value, 'AB');
  assert.deepEqual(maskitoOptions({ mask: phone }).mask, phone);
  // A preprocessor sees what @maskito/core shows it: the state before the edit, the replaced range selected, and the text for it.
  const seen = [], spy = { mask: /^\d*$/, preprocessors: [({ elementState: s, data }, kind) => { seen.push([s.value, ...s.selection, data, kind]); return { elementState: s, data: data.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) }; }] };
  const step = (value, selection, next, caret) => { const { value: v, selection: at } = applyMask(spy, { value, selection }, { value: next, selection: [caret, caret] }); return [v, ...at]; };
  assert.deepEqual(step('12', [1, 1], '1３2', 2), ['132', 2, 2]);
  assert.deepEqual(step('123', [1, 2], '1４3', 2), ['143', 2, 2]);
  assert.deepEqual(step('1234', [3, 3], '124', 2), ['124', 2, 2]);
  assert.deepEqual(step('1234', [1, 1], '134', 1), ['134', 1, 1]);
  assert.deepEqual(step('12', [1, 1], '1x2', 2), ['12', 1, 1]);
  assert.deepEqual(seen, [['12', 1, 1, '３', 'insert'], ['123', 1, 2, '４', 'insert'], ['1234', 2, 3, '', 'deleteBackward'], ['1234', 1, 2, '', 'deleteForward'], ['12', 1, 1, 'x', 'insert']]);
  // Native pipeline on the testing host: a composition is not rewritten; the committed input is.
  const m = renderTest(() => Input({ id: 'phone', use: mask({ mask: phone }) }));
  const field = m.find(Input, { id: 'phone' });
  field.type('1234'); assert.equal(field.element.value, '(123) 4');
  m.dispose();
});

test('After an await: a toast, a question and a menu find the main window, stay in the window they began in, and do nothing once all are closed', async () => {
  const later = () => new Promise(r => setTimeout(r, 0));
  const texts = t => t.findAll(Text).map(v => v.element.textContent ?? '').join('|');
  const main = renderTest(() => [Toaster({ id: 'toasts' }), View({ id: 'main' })]), second = renderTest(() => [Toaster({ id: 'toasts' }), View({ id: 'second' })]);
  await later();
  toast('Copied', { id: 'c' }); toast.error('No'); await toast.promise(Promise.resolve(1), { loading: 'L', success: 'Done', error: 'E' }).unwrap();
  assert.deepEqual(toast.list().map(r => r.message), ['Copied', 'No', 'Done']);
  assert.equal(main.findAll(View).filter(v => ['status', 'alert'].includes(attr(v, 'role'))).length, 3);
  assert.equal(second.findAll(View).filter(v => ['status', 'alert'].includes(attr(v, 'role'))).length, 0);
  toast.dismiss('c');
  const asked = confirm('Sure?', { okLabel: 'Yes' });
  await later();
  main.find('button', { text: 'Yes' }).click();
  assert.equal(await asked, true);
  let ran; const menu = popupMenu([{ id: 'x', label: 'Do it', run: () => { ran = toast.list().length; } }], { x: 1, y: 1 });
  await later();
  byRole(main, 'menuitem')[0].click();
  assert.deepEqual([await menu, ran], [true, 2]);
  main.dispose();
  await later();
  toast('To the one that is left'); assert.deepEqual(toast.list().map(r => r.message), ['To the one that is left']);
  second.dispose();
  await later();
  toast('Nobody'); toast.error('Nobody'); toast.dismiss();
  assert.deepEqual([toast.list().length, await confirm('Nobody?'), await popupMenu([{ id: 'x', label: 'x', run: () => {} }], { x: 0, y: 0 })], [0, false, false]);
  await alert('Nobody');
});
