import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Input, Show, TextArea, View, a11y, exit, onMount, render } from '@lapisui/core';
import { Button } from '@lapisui/primitives';
import { expression } from '@lapisui/core/bridge';
import { renderTest } from '@lapisui/core/testing';
import { effect, signal } from '@lapisui/core/signals';
import * as primitives from '@lapisui/primitives';
import { Document } from '../../lapis/test/ui/dom-fixture.mjs';
const { Dialog, Sheet, Select, Slider, Toaster, toasts, Form, Field, Combobox, Switch, Menu } = primitives;

test('dismiss leaves at exit start, returns on cancellation and leaves on refresh', async () => {
  let mounted = true, calls = 0, release;
  const open = signal(true), gate = new Promise(resolve => { release = resolve; });
  const app = renderTest(() => mounted ? Show({ get when() { return open.value; },
    children: () => View({ use: [primitives.dismiss(() => calls++), exit(() => gate)] }),
  }) : null);
  const escape = () => app.host.fire(0, 'keydown', 'Escape').defaultPrevented;
  open.value = false;
  assert.equal(escape(), false);
  open.value = true;
  assert.equal(escape(), true);
  assert.equal(calls, 1);
  release();
  await app.settle();
  mounted = false;
  app.refresh();
  await Promise.resolve();
  assert.equal(escape(), false);
  assert.equal(calls, 1);
  app.dispose();
});

test('each headless component has a public subpath and core has no private exports', async () => {
  const core = JSON.parse(readFileSync(new URL('../../lapis/package.json', import.meta.url)));
  // `@typelith/bindgen-runtime` is the one dependency of core so `Window` and the capability packages throw the same `PlatformError` class.
  assert.deepEqual(core.dependencies, { '@typelith/bindgen-runtime': 'workspace:*' });
  for (const path of ['native','host','compositor','dom','text-input','input','components','ecosystem'])
    assert.equal(core.exports['./' + path], undefined);
  for (const name of 'Dialog AlertDialog Sheet Popover HoverCard Menu ContextMenu Tooltip Toast Toaster Select Combobox Tabs Accordion Collapsible Checkbox Switch RadioGroup ToggleGroup Slider Progress ScrollArea Field Label Form Swipeable Separator'.split(' ')) {
    const path = name.replace(/[A-Z]/g, (letter, index) => (index ? '-' : '') + letter.toLowerCase());
    const api = await import('@lapisui/primitives/' + path);
    assert.equal(typeof api[name], 'function', name);
    assert.equal(api[name], primitives[name]);
  }
  assert.equal(typeof primitives.Popover.Arrow, 'function');
  assert.equal(typeof (await import('@lapisui/primitives/mask')).maskAttachment, 'function');
  assert.equal(typeof (await import('@lapisui/primitives/carousel')).carousel, 'function');
  assert.equal(primitives.Dialog.Overlay, undefined);
});

test('toast sessions isolate identical ids, freeze remaining time across hover and focus', () => {
  let a, b;
  const first = renderTest(() => { a = toasts(); return Toaster({id:'region'}); });
  const second = renderTest(() => { b = toasts(); return Toaster({}); });
  a.show('A', { id:'same', duration:1000 });
  b.show('B', { id:'same', duration:1000 });
  first.advance(600);
  const region = first.find(View, {id:'region'}), close = first.find('button');
  region.pointer('pointerenter',0,0);
  close.focus();
  region.pointer('pointerleave',0,0);
  first.advance(3000);
  assert.equal(a.list()[0].message, 'A');
  close.blur();
  first.advance(399);
  assert.equal(a.list().length, 1);
  first.advance(1);
  assert.equal(a.list().length, 0);
  assert.equal(b.list()[0].message, 'B');
  first.dispose(); second.dispose();
});

test('Sheet → Select → Toast keeps Escape on the top interactive layer and swallows closing press', async () => {
  let queue, finish, clicks = 0;
  const wait = new Promise(resolve => { finish = resolve; });
  const t = renderTest(() => {
    queue = toasts();
    return [Button({id:'page', onClick:()=>clicks++}), Sheet({children:[
      Sheet.Trigger({id:'open',children:'Open'}),
      Sheet.Portal({children:[Sheet.Backdrop({id:'back'}), Sheet.Popup({id:'sheet',use:exit(()=>wait),children:[
        Sheet.Title({children:'Choose'}),
        Select({children:[Select.Trigger({id:'select',children:'Select'}),Select.Content({children:Select.Item({value:'A',id:'a',children:'A'})})]})
      ]})]})
    ]}), Toaster({})];
  }, {accessibility:true});
  const open = t.find('view',{id:'open'}), page = t.find('view',{id:'page'});
  open.click();
  assert.equal(t.getByRole('dialog').a11y.name,'Choose');
  const select = t.find('view',{id:'select'});
  select.click();
  queue.show('Saved');
  assert.equal(t.getByRole('status').a11y.role,'status');
  t.find(View,{id:'a'}).key('Escape');
  assert.equal(t.queryByRole('listbox'),null);
  assert.equal(t.getByRole('dialog').a11y.name,'Choose');
  const sheet = t.find(View,{id:'sheet'}).element;
  t.find(View,{id:'back'}).pointer('pointerdown',0,0);
  assert.equal(sheet.attributes.get('data-ending'),'');
  assert.equal(sheet.attributes.get('data-state'),'closed');
  assert.equal(t.host.active,open.element.id);
  assert.equal(t.queryByRole('dialog'),null);
  page.pointer('pointerup',0,0);
  t.host.fire(page.element.id,'click');
  assert.equal(clicks,0);
  page.click(); assert.equal(clicks,1);
  finish(); await t.settle(); t.dispose();
});

test('IME owns Enter and first Escape in Combobox and Field', () => {
  const selected = [];
  let submissions = 0;
  const t = renderTest(() => Form({onSubmit:()=>submissions++, children:[
    Field({children:[Field.Label({children:'Name'}),Field.Input({id:'field'}),Field.Description({children:'Full name'})]}),
    Combobox({options:['A'],onValueChange:v=>selected.push(v),children:[
      Combobox.Input({id:'input'}), Combobox.Popup({id:'popup',children:Combobox.Option({index:0})})
    ]})
  ]}));
  const field = t.find(Input,{id:'field'});
  field.focus(); field.ime().compose('ni'); field.key('Enter');
  assert.equal(submissions,0);
  field.key('Enter'); assert.equal(submissions,1);
  const input = t.find(Input,{id:'input'});
  input.click(); input.ime().compose('zh'); input.key('Enter');
  assert.deepEqual(selected,[]);
  input.ime().compose('ni'); input.key('Escape');
  assert.equal(t.findAll(View,{id:'popup'}).length,1);
  input.key('Escape'); assert.equal(t.findAll(View,{id:'popup'}).length,0);
  input.key('ArrowDown'); input.key('Enter');
  assert.deepEqual(selected,['A']); assert.equal(submissions,1);
  t.dispose();
});

test('render preserves ref, use, live aria/data and user cancellation, and rejects siblings', () => {
  let ref, attached, calls = 0;
  const t = renderTest(() => Switch({id:'sw',ref:e=>{ref=e;},use:e=>{attached=e;},
    render:props=>{calls++;return View(props);},onClick:e=>e.preventDefault(),'data-id':'custom'}));
  const sw = t.find(View,{id:'sw'});
  assert.equal(sw.element,ref);assert.equal(ref,attached);assert.equal(calls,1);
  assert.equal(ref.attributes.get('data-id'),'custom');
  sw.click();assert.equal(ref.attributes.get('aria-checked'),'false');
  sw.key(' ');assert.equal(ref.attributes.get('aria-checked'),'true');
  t.dispose();
  assert.throws(()=>renderTest(()=>Dialog({children:Dialog.Trigger({render:()=>[View({}),View({})]})})),/single element/);
});

test('Menu responds to live item eligibility and typeahead labels', () => {
  const disabled = signal(true), text = signal('Old');
  const t = renderTest(()=>Menu({defaultOpen:true,children:Menu.Content({id:'menu',children:[
    Menu.Item({id:'one',children:'First'}),Menu.Item({id:'two',get disabled(){return disabled.value;},get textValue(){return text.value;}})
  ]})}));
  const menu = t.find(View,{id:'menu'});
  menu.key('End');assert.equal(t.host.active,t.find(View,{id:'one'}).element.id);
  disabled.value=false;text.value='New';menu.key('n');
  assert.equal(t.host.active,t.find(View,{id:'two'}).element.id);
  t.dispose();
});

test('Sheet signed axis and progress on all four edges', () => {
  for (const [direction, dx, dy] of [['left',-40,0],['right',40,0],['top',0,-40],['bottom',0,40]]) {
    let progress;
    const t = renderTest(()=>Sheet({direction,defaultOpen:true,progress:p=>{progress=p;},
      children:Sheet.Portal({children:Sheet.Popup({id:'sheet'})})}),{sizes:{sheet:{width:100,height:100}}});
    const sheet = t.find(View,{id:'sheet'});
    assert.equal(progress.peek(),1);
    sheet.pointer('pointerdown',50,50);
    sheet.pointer('pointermove',50+dx,50+dy);
    assert.equal(progress.peek(),0.6,direction);
    sheet.pointer('pointerup',50+dx,50+dy);
    assert.equal(progress.peek(),0);
    t.dispose();
  }
});

test('returning focus after dismissal does not swallow a keyboard click', () => {
  const t = renderTest(() => Dialog({children:[
    Dialog.Trigger({id:'opener'}),
    Dialog.Portal({children:[Dialog.Backdrop({id:'backdrop'}), Dialog.Popup({id:'popup'})]})
  ]}));
  const opener = t.find('view',{id:'opener'});
  opener.click();
  t.find(View,{id:'backdrop'}).pointer('pointerdown',0,0);
  assert.equal(t.host.active,opener.element.id);
  opener.pointer('pointerup',0,0);
  opener.key('Enter');
  assert.ok(t.find(View,{id:'popup'}));
  t.dispose();
});

test('Form: Enter submits from a single-line field; a button and a text area keep their own Enter', () => {
  const log = [];
  const t = renderTest(() => Form({ onSubmit: () => log.push('submit'), children: [
    Input({ id: 'field' }), TextArea({ id: 'area', defaultValue: 'a' }), Button({ id: 'cancel', onClick: () => log.push('cancel'), children: 'Cancel' }),
  ] }));
  t.find('view', { id: 'cancel' }).key('Enter');
  assert.deepEqual(log, ['cancel']);
  const area = t.find('textarea', { id: 'area' });
  area.focus(); area.select(1, 1); area.key('Enter');
  assert.equal(area.element.value, 'a\n');
  t.find('input', { id: 'field' }).key('Enter');
  assert.deepEqual(log, ['cancel', 'submit']);
  t.dispose();
});

test('Form on the Web: the browser keeps its default for Enter in a text area and on a button', () => {
  const doc = new Document(), log = [];
  const app = render(() => Form({ onSubmit: () => log.push('submit'), children: [Input({}), TextArea({}), Button({ onClick: () => log.push('cancel') })] }), doc.body);
  const [input, area, button] = doc.body.childNodes.find(node => node.getAttribute?.('role') === 'form').childNodes;
  button.click = () => button.fire('click');
  const enter = node => node.fire('keydown', Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key: 'Enter', isComposing: false })).defaultPrevented;
  assert.equal(enter(area), false);
  assert.equal(enter(button), true);
  assert.deepEqual(log, ['cancel']);
  assert.equal(enter(input), true);
  assert.deepEqual(log, ['cancel', 'submit']);
  app.dispose();
});

test('Combobox options replaced while the popup is open: what is shown is what is chosen, and the highlight stays in the list', () => {
  const options = signal(['甲', '乙', '丙']), selected = [];
  const t = renderTest(() => Combobox({ get options() { return options.value; }, onValueChange: value => selected.push(value), children: [
    Combobox.Input({ id: 'input' }), Combobox.Popup({ children: [0, 1, 2].map(index => Show({ get when() { return index < options.value.length; }, children: Combobox.Option({ index }) })) }),
  ] }), { accessibility: true });
  const input = t.find(Input, { id: 'input' }), shown = () => t.findAll(View).filter(node => node.element.attributes.get('role') === 'option');
  const active = () => t.host.nodes.find(node => node.attributes.get('id') === input.element.attributes.get('aria-activedescendant') && t.host.connected(node.id));
  input.click();
  const option = shown()[0].element;
  options.value = ['丁', '戊', '己'];
  assert.equal(shown()[0].element, option);
  assert.deepEqual(shown().map(node => node.text), ['丁', '戊', '己']);
  assert.ok(t.getByRole('option', { name: '丁' }));
  shown()[0].click();
  assert.deepEqual(selected, ['丁']);
  input.key('ArrowUp');
  assert.equal(t.host.text(active().id), '己');
  options.value = ['庚'];
  assert.equal(t.host.text(active().id), '庚');
  assert.equal(shown()[0].element.attributes.get('data-highlighted'), '');
  input.key('Enter');
  assert.deepEqual(selected, ['丁', '庚']);
  input.click(); options.value = [];
  assert.equal(input.element.attributes.has('aria-activedescendant'), false);
  input.key('Enter');
  assert.deepEqual(selected, ['丁', '庚']);
  t.dispose();
});

test('Slider: every value is in the range, with the decimals of min and of the step', () => {
  for (const [props, start, right, home, end] of [
    [{ min: 0.25, max: 5.25, step: 1 }, 0.25, 1.25, 0.25, 5.25],
    [{ min: 0, max: 1e-6, step: 1e-7 }, 0, 1e-7, 0, 1e-6],
    [{ min: -0.5, max: 0.5, step: 0.25 }, -0.5, -0.25, -0.5, 0.5],
    [{ min: 0, max: 10, step: 3 }, 0, 3, 0, 9], // a value is on a step, as in a browser's range input
  ]) {
    const sent = [], t = renderTest(() => Slider({ ...props, onValueCommit: value => sent.push(value), children: Slider.Thumb({ id: 'thumb' }) }));
    const thumb = t.find(View, { id: 'thumb' }), now = () => Number(thumb.element.attributes.get('aria-valuenow'));
    assert.equal(now(), start);
    thumb.key('ArrowRight'); assert.equal(now(), right);
    thumb.key('Home'); assert.equal(now(), home);
    thumb.key('End'); assert.equal(now(), end);
    assert.deepEqual(sent, [right, home, end]);
    t.dispose();
  }
});

test('toast.promise replaces only its own loading toast', async () => {
  let queue; const t = renderTest(() => { queue = toasts(); return Toaster({}); });
  const save = name => { let end; const work = new Promise((done, fail) => { end = { done, fail }; }); const shown = queue.promise(work, { loading: name, success: name + ' saved', error: name + ' failed' }, { id: 'save' }); return { ...end, shown }; };
  const list = () => queue.list().map(record => record.message), a = save('A'), b = save('B');
  b.done(); await b.shown.unwrap(); assert.deepEqual(list(), ['B saved']);
  a.fail(new Error('late')); await assert.rejects(a.shown.unwrap(), /late/); assert.deepEqual(list(), ['B saved']);
  const c = save('C'); queue.dismiss('save'); queue.show('by hand', { id: 'save' });
  c.done(); await c.shown.unwrap(); assert.deepEqual(list(), ['by hand']);
  const replace = effect(() => {
    if (queue.list().some(record => record.type === 'loading')) queue.show('during delivery', { id: 'save' });
  });
  const d = save('D'); replace.dispose();
  d.done(); await d.shown.unwrap(); assert.deepEqual(list(), ['during delivery']);
  t.dispose();
});

test('confirm and a Web menu answer when what asked goes, and a command that throws rejects', async () => {
  const { confirm, popupMenu } = primitives, item = run => [{ id: 'x', label: 'Do it', run }], at = { x: 0, y: 0 };
  const asks = [() => confirm('Sure?'), () => popupMenu(item(() => {}), at)];
  const settled = async promise => { let out = 'pending'; promise.then(value => { out = value; }, error => { out = error.message; }); for (let i = 0; i < 40; i++) await Promise.resolve(); return out; };
  for (const ask of asks) {
    const shown = signal(true); let answer;
    const Asks = () => { onMount(() => { answer = ask(); }); return View({}); };
    const t = renderTest(() => [Show({ get when() { return shown.value; }, children: () => expression(Asks) }), Button({ id: 'ask', onClick: () => { answer = ask(); } })]);
    assert.equal(await settled(answer), 'pending');
    shown.value = false; await t.settle();
    assert.equal(await settled(answer), false, 'its component left');
    t.find('view', { id: 'ask' }).click(); assert.equal(await settled(answer), 'pending');
    t.dispose(); assert.equal(await settled(answer), false, 'the window closed');
  }
  const t = renderTest(() => View({ id: 'page' }));
  let answer; t.find(View, { id: 'page' }).element.addEventListener('click', () => { answer = popupMenu(item(() => { throw new Error('broken'); }), at); });
  t.find(View, { id: 'page' }).click(); await settled(answer);
  t.findAll(View).find(node => node.element.attributes.get('role') === 'menuitem').click();
  assert.equal(await settled(answer), 'broken');
  t.dispose();
});

test('popupMenu draws a menu on host refusal and handles selection and Escape', async () => {
  let requests = 0, runs = 0;
  const t = renderTest(() => View({}));
  t.host.popupMenu = () => { requests++; return undefined; };
  const open = () => primitives.popupMenu([{ id: 'copy', label: 'Copy', run: () => { runs++; } }], { x: 10, y: 20 });
  try {
    const selected = open();
    t.getByRole('menuitem', { name: 'Copy' }).click();
    assert.equal(await selected, true);
    assert.equal(runs, 1);
    await t.settle();
    const escaped = open();
    t.getByRole('menuitem', { name: 'Copy' }).key('Escape');
    assert.equal(await escaped, false);
    assert.equal(runs, 1);
    assert.equal(requests, 2);
  } finally { t.dispose(); }
});

test('popupMenu does not draw a second menu after native dismissal', async () => {
  const t = renderTest(() => View({}));
  let requests = 0;
  t.host.popupMenu = () => { requests++; return Promise.resolve(null); };
  try {
    const answer = primitives.popupMenu([{ id: 'copy', label: 'Copy', run: () => assert.fail() }], { x: 10, y: 20 });
    await t.settle();
    assert.equal(requests, 1);
    assert.equal(t.queryByRole('menu'), null);
    assert.equal(await answer, false);
  } finally { t.dispose(); }
});

test('a tooltip adds to the description its trigger has, and takes only its own away', () => {
  const hint = signal('one'), tip = signal(true), show = primitives.tooltip('Saves the file', { delay: 0 });
  const t = renderTest(() => [Button({ id: 'save', get use() { return [a11y({ get describedBy() { return hint.value; } }), ...(tip.value ? [show] : [])]; } }), View({ id: 'one' }), View({ id: 'two' })]);
  const save = t.find('view', { id: 'save' }), ids = () => (save.element.attributes.get('aria-describedby') ?? '').split(' ');
  const shown = () => t.findAll(View).filter(node => node.element.attributes.get('role') === 'tooltip').map(node => node.element.attributes.get('id'));
  assert.deepEqual(ids(), ['one']);
  save.focus(); assert.equal(shown().length, 1); assert.deepEqual(ids(), ['one', ...shown()]);
  hint.value = 'two'; assert.deepEqual(ids(), ['two', ...shown()]);
  save.blur(); assert.deepEqual(ids(), ['two']);
  save.focus(); assert.equal(ids().length, 2);
  tip.value = false; assert.deepEqual(ids(), ['two']);
  t.dispose();
});

test('a disabled Menu.Trigger opens nothing, also from the keys it still gets', () => {
  const off = signal(true), t = renderTest(() => Menu({ children: [Menu.Trigger({ id: 'open', get disabled() { return off.value; } }), Menu.Content({ id: 'menu' })] }));
  const press = () => { t.host.fire(t.find('view', { id: 'open' }).element.id, 'keydown', 'ArrowDown'); return t.findAll(View, { id: 'menu' }).length; };
  assert.equal(press(), 0); off.value = false; assert.equal(press(), 1);
  t.dispose();
});

test('on the Web a disabled part is no Tab stop; enabled it has its own tabindex again', () => {
  const doc = new Document(), off = signal(true), index = signal(3);
  const app = render(() => [Menu({ children: Menu.Trigger({ get disabled() { return off.value; } }) }), View({ role: 'button', get tabIndex() { return index.value; }, get disabled() { return off.value; } })], doc.body);
  const indexes = () => doc.body.childNodes.filter(node => node.getAttribute?.('role') === 'button').map(node => node.getAttribute('tabindex'));
  assert.deepEqual(indexes(), ['-1', '-1']);
  index.value = 5; assert.deepEqual(indexes(), ['-1', '-1']);
  off.value = false; assert.deepEqual(indexes(), ['0', '5']);
  off.value = true; index.value = undefined; assert.deepEqual(indexes(), ['-1', '-1']);
  off.value = false; assert.deepEqual(indexes(), ['0', '0']);
  app.dispose();
});

test('keys that belong to something else are left to it: a field in a panel, a space in a search, an Escape a tooltip or card used', () => {
  const picked = [];
  const t = renderTest(() => [
    primitives.Accordion({ type: 'single', collapsible: true, defaultValue: 'a', children: primitives.Accordion.Item({ value: 'a', children: [
      primitives.Accordion.Trigger({ id: 'head' }), primitives.Accordion.Content({ children: Input({ id: 'inner', defaultValue: 'text' }) })] }) }),
    Menu({ defaultOpen: true, children: Menu.Content({ id: 'menu', children: ['Save', 'Save as'].map(name => Menu.Item({ id: name, children: name, onSelect: () => picked.push(name) })) }) }),
  ]);
  const inner = t.find(Input, { id: 'inner' });
  inner.focus(); inner.key('Home');
  assert.equal(t.host.active, inner.element.id);
  const save = t.find(View, { id: 'Save' }), saveAs = t.find(View, { id: 'Save as' });
  t.find(View, { id: 'menu' }).key('ArrowDown'); assert.equal(t.host.active, save.element.id);
  for (const char of 'save a') t.find(View, { id: t.host.element(t.host.active).attributes.get('id') }).key(char);
  assert.deepEqual(picked, []);
  assert.equal(t.host.active, saveAs.element.id);
  t.dispose();
  const d = renderTest(() => Dialog({ defaultOpen: true, children: Dialog.Portal({ children: Dialog.Popup({ id: 'dialog', children: [
    Button({ id: 'save', use: primitives.tooltip('Saves', { delay: 0 }) })] }) }) }));
  const button = d.find('view', { id: 'save' });
  button.focus(); button.key('Escape');
  assert.equal(d.findAll(View, { id: 'dialog' }).length, 1);
  d.dispose();
});

test('Tooltip: class and style are the button\'s, contentClass the bubble\'s; a press brings no tooltip at once', () => {
  const t = renderTest(() => primitives.Tooltip({ id: 'save', class: 'button-look', contentClass: 'bubble-look', content: 'Saves' }));
  const button = t.find('view', { id: 'save' }), bubbles = () => t.findAll(View).filter(n => n.element.attributes.get('role') === 'tooltip');
  button.pointer('pointerdown', 0, 0); button.focus(); button.pointer('pointerup', 0, 0);
  assert.equal(bubbles().length, 0);
  button.blur(); button.focus();
  assert.equal(bubbles().length, 1);
  assert.match(String(bubbles()[0].element.attributes.get('class')), /^bubble-look$/);
  t.dispose();
});

test('HoverCard: the pointer can move into the card, and Tab goes into it', () => {
  const t = renderTest(() => primitives.HoverCard({ id: 'name', content: Button({ id: 'link', children: 'Open' }) }));
  const trigger = t.find(View, { id: 'name' }), links = () => t.findAll('view', { id: 'link' });
  trigger.pointer('pointerenter', 0, 0); t.advance(400);
  trigger.pointer('pointerleave', 0, 0);
  links()[0].pointer('pointerenter', 0, 0);
  const card = t.host.element(links()[0].id); // the card is the link's parent
  t.host.fire(card.parent.id ?? card.parent, 'pointerenter'); t.advance(500);
  assert.equal(links().length, 1);
  trigger.focus(); trigger.key('Tab');
  assert.equal(t.host.active, links()[0].element.id);
  assert.equal(links().length, 1);
  t.dispose();
});

test('arrow keys pass a disabled item; generated ids have no space', () => {
  const t = renderTest(() => [
    primitives.ToggleGroup({ children: ['a', 'b', 'c'].map(value => primitives.ToggleGroup.Item({ id: value, value, disabled: value === 'b', children: value })) }),
    primitives.Tabs({ defaultValue: 'Account settings', children: [primitives.Tabs.List({ children: primitives.Tabs.Trigger({ id: undefined, value: 'Account settings' }) }), primitives.Tabs.Content({ value: 'Account settings' })] }),
  ]);
  const a = t.find('view', { id: 'a' });
  a.focus(); a.key('ArrowRight');
  assert.equal(t.host.active, t.find('view', { id: 'c' }).element.id);
  const tab = t.findAll(View).find(n => n.element.attributes.get('role') === 'tab');
  assert.doesNotMatch(tab.element.attributes.get('aria-controls'), /\s/);
  t.dispose();
});

test('option labels: numbers and reactive text count, and a closed Select already shows its chosen one', () => {
  const unit = signal('页');
  const t = renderTest(() => primitives.Select({ defaultValue: 'p3', children: [
    Select.Trigger({ id: 'trigger', children: Select.Value({ id: 'value' }) }),
    Select.Content({ children: [Select.Item({ value: 'p3', children: [3, ' ', expression(() => unit.value)] })] }),
  ] }));
  assert.equal(t.find('text', { id: 'value' }).text, '3 页');
  assert.equal(t.findAll(View).filter(n => n.element.attributes.get('role') === 'option').length, 0);
  t.find('view', { id: 'trigger' }).click();
  assert.equal(t.findAll(View).filter(n => n.element.attributes.get('role') === 'option').length, 1);
  t.dispose();
});

test('Combobox: typing is the field\'s text, choosing sets the value, Tab closes the list; a submenu closes with Tab', () => {
  const typed = [], chosen = [];
  const t = renderTest(() => [Combobox({ options: ['Apple'], onInputValueChange: v => typed.push(v), onValueChange: v => chosen.push(v), children: [
    Combobox.Input({ id: 'input' }), Combobox.Popup({ id: 'popup', children: Combobox.Option({ index: 0, id: 'o' }) })] }),
  Menu({ defaultOpen: true, children: Menu.Content({ id: 'menu', children: Menu.Sub({ defaultOpen: true, children: [
    Menu.SubTrigger({ children: 'More' }), Menu.SubContent({ children: Menu.Item({ id: 'deep', children: 'Deep' }) })] }) }) })]);
  const deep = t.find(View, { id: 'deep' });
  deep.focus(); deep.key('Tab');
  assert.equal(t.findAll(View, { id: 'menu' }).length, 0);
  const input = t.find(Input, { id: 'input' });
  input.focus(); input.type('Ap');
  assert.deepEqual([typed.at(-1), chosen, input.element.value, t.findAll(View, { id: 'popup' }).length], ['Ap', [], 'Ap', 1]);
  input.key('Enter');
  assert.deepEqual([chosen, input.element.value], [['Apple'], 'Apple']);
  input.type('x'); input.key('Tab');
  assert.equal(t.findAll(View, { id: 'popup' }).length, 0);
  t.dispose();
});

test('Sheet: a drag held still is no fling, and a controlled reopen starts at the largest snap point', () => {
  const open = signal(true);
  let progress;
  const t = renderTest(() => Sheet({ get open() { return open.value; }, onOpenChange: v => { open.value = v; }, snapPoints: [0.4, 1], progress: p => { progress = p; },
    children: Sheet.Portal({ children: Sheet.Popup({ id: 'sheet' }) }) }), { sizes: { sheet: { width: 100, height: 100 } } });
  const sheet = () => t.find(View, { id: 'sheet' });
  sheet().pointer('pointerdown', 0, 0); t.advance(1); sheet().pointer('pointermove', 0, 20); t.advance(2000); sheet().pointer('pointerup', 0, 20);
  assert.equal(progress.peek(), 1);
  sheet().pointer('pointerdown', 0, 0); t.advance(500); sheet().pointer('pointermove', 0, 55); t.advance(2000); sheet().pointer('pointerup', 0, 55);
  assert.equal(progress.peek(), 0.4);
  open.value = false; open.value = true;
  assert.equal(progress.peek(), 1);
  t.dispose();
});

test('Slider: a controlled value out of range shows at its end; a press on the track focuses the thumb, another button does nothing', () => {
  const sent = [];
  const t = renderTest(() => Slider({ id: 'root', value: 150, onValueChange: v => sent.push(v), children: Slider.Thumb({ id: 'thumb' }) }), { sizes: { root: { width: 100, height: 10 } } });
  const thumb = t.find(View, { id: 'thumb' }), root = t.find(View, { id: 'root' });
  assert.equal(thumb.element.attributes.get('aria-valuenow'), '100');
  root.pointer('pointerdown', 50, 0, 1, 'mouse', { button: 2 });
  assert.deepEqual(sent, []);
  root.pointer('pointerdown', 50, 0);
  assert.equal(t.host.active, thumb.element.id);
  t.dispose();
});

test('toast.promise keeps its description and a formatter that throws ends the loading toast; AlertDialog tells its caller of an outside press', async () => {
  let queue, pressed = 0;
  const t = renderTest(() => { queue = toasts(); return [Toaster({}), primitives.AlertDialog({ defaultOpen: true, children: primitives.AlertDialog.Portal({ children: [
    primitives.AlertDialog.Backdrop({ id: 'back' }), primitives.AlertDialog.Popup({ id: 'alert', onPointerDownOutside: () => pressed++ })] }) })]; });
  t.find(View, { id: 'back' }).pointer('pointerdown', 0, 0);
  assert.deepEqual([pressed, t.findAll(View, { id: 'alert' }).length], [1, 1]);
  await queue.promise(Promise.resolve(1), { loading: 'up', success: 'done', error: 'bad', description: 'report.pdf' }, { id: 'a' }).unwrap();
  await assert.rejects(queue.promise(Promise.resolve({}), { loading: 'up', success: r => r.data.name, error: 'bad' }, { id: 'b' }).unwrap(), TypeError);
  assert.deepEqual(queue.list().map(r => [r.type, r.message, r.options.description]), [['success', 'done', 'report.pdf'], ['error', 'bad', undefined]]);
  t.dispose();
});

test('native carousel: startIndex past the last snap, new sizes, and a loop drag round the end', async () => {
  const { carousel } = await import('@lapisui/primitives/carousel');
  const sizes = { view: { width: 100, height: 10 }, row: { width: 100, height: 10 } };
  for (let i = 0; i < 3; i++) sizes['s' + i] = { width: 100, height: 10, x: i * 100 };
  let api, loop;
  const t = renderTest(() => View({ id: 'view', use: carousel({ startIndex: 9 }, a => { api = a; }), children: View({ id: 'row', children: [0, 1, 2].map(i => View({ id: 's' + i })) }) }), { sizes });
  assert.equal(api.selectedScrollSnap(), 2);
  t.setSize(t.find(View, { id: 'view' }).element, 300, 10); t.flushResize();
  assert.equal(api.selectedScrollSnap(), 0);
  t.dispose();
  const l = renderTest(() => View({ id: 'view', use: carousel({ loop: true, align: 'start' }, a => { loop = a; }), children: View({ id: 'row', children: [0, 1, 2].map(i => View({ id: 's' + i })) }) }), { sizes });
  const row = l.find(View, { id: 'row' });
  row.pointer('pointerdown', 0, 0); row.pointer('pointermove', 30, 0); row.pointer('pointermove', 60, 0); row.pointer('pointerup', 60, 0);
  assert.equal(loop.selectedScrollSnap(), 2);
  l.dispose();
});

test('the Web popup menu shows a command\'s shortcut', () => {
  const t = renderTest(() => View({ id: 'page' }));
  t.find(View, { id: 'page' }).element.addEventListener('click', () => { void primitives.popupMenu([{ id: 'x', label: 'Copy', shortcut: 'Ctrl+C', run() {} }], { x: 0, y: 0 }); });
  t.find(View, { id: 'page' }).click();
  assert.equal(t.findAll('text', { text: 'Ctrl+C' }).length, 1);
  t.dispose();
});

test('Menu.Sub hovered open focuses its first item when ArrowRight activates SubTrigger', () => {
  const t = renderTest(() => Menu({
    defaultOpen: true,
    children: [
      Menu.Trigger({ id: 'root-trigger', children: 'Menu' }),
      Menu.Content({
        children: Menu.Sub({
          children: [
            Menu.SubTrigger({ id: 'sub-trigger', children: 'More' }),
            Menu.SubContent({
              children: [
                Menu.Item({ id: 'sub-copy', children: 'Copy' }),
                Menu.Item({ id: 'sub-paste', children: 'Paste' }),
              ],
            }),
          ],
        }),
      }),
    ],
  }));
  const subTrigger = t.find(View, { id: 'sub-trigger' });
  subTrigger.pointer('pointerenter', 5, 5);
  assert.equal(t.findAll(View, { id: 'sub-copy' }).length, 1);
  assert.equal(t.host.element(t.host.focused()), subTrigger.element, 'hover opens submenu without stealing focus');
  subTrigger.key('ArrowRight');
  assert.equal(t.host.element(t.host.focused()), t.find(View, { id: 'sub-copy' }).element, 'ArrowRight moves focus into the already-open submenu');
  t.dispose();
});

test('Tabs syncs dynamic orientation and dynamic Trigger value to roving keyboard navigation', () => {
  const { Tabs } = primitives;
  const vertical = signal(false);
  const second = signal('b');
  const selected = [];
  const t = renderTest(() => Tabs({
    defaultValue: 'a',
    get orientation() { return vertical.value ? 'vertical' : 'horizontal'; },
    onValueChange: v => selected.push(v),
    children: Tabs.List({
      id: 'tablist',
      children: [
        Tabs.Trigger({ id: 't1', value: 'a', children: 'A' }),
        Tabs.Trigger({ id: 't2', get value() { return second.value; }, children: 'B' }),
      ],
    }),
  }));
  const t1 = t.find('view', { id: 't1' });
  t1.focus();
  vertical.value = true;
  second.value = 'c';
  t1.key('ArrowRight');
  assert.deepEqual(selected, [], 'vertical tablist ignores horizontal ArrowRight');
  t1.key('ArrowDown');
  assert.deepEqual(selected, ['c'], 'vertical tablist moves with ArrowDown and selects updated trigger value');
  t.dispose();
});

test('Popover.Content re-anchors reactively when placement changes while open', () => {
  const { Popover } = primitives;
  const placement = signal('bottom-start');
  const t = renderTest(() => Popover({
    open: true,
    children: [
      Popover.Trigger({ id: 'p-trig', children: 'Open' }),
      Popover.Content({ id: 'p-body', get placement() { return placement.value; }, children: 'Body' }),
    ],
  }));
  const body = t.find(View, { id: 'p-body' }).element;
  assert.equal(body.attributes.get('data-side'), 'bottom');
  assert.equal(body.attributes.get('data-align'), 'start');
  placement.value = 'top-end';
  assert.equal(body.attributes.get('data-side'), 'top');
  assert.equal(body.attributes.get('data-align'), 'end');
  t.dispose();
});

test('a part outside of its component says what it has to be inside of', () => {
  const { Accordion, Checkbox, Collapsible, ContextMenu, Popover, RadioGroup, Tabs } = primitives;
  const show = (part, props = {}) => () => renderTest(() => part({ value: 'a', ...props }));
  for (const [part, message] of [
    [show(Dialog.Trigger), 'Dialog.Trigger must be inside <Dialog>'],
    [show(Dialog.Popup), 'Dialog.Popup must be inside <Dialog>'],
    [show(Sheet.Popup), 'Sheet.Popup must be inside <Sheet>'],
    [show(Popover.Content), 'Popover.Content must be inside <Popover>'],
    [show(Select.Trigger), 'Select.Trigger must be inside <Select>'],
    [show(Menu.Trigger), 'Menu.Trigger must be inside <Menu>'],
    [show(Menu.Item), 'Menu items must be inside <Menu.Content> or <Menu.SubContent>'],
    [show(ContextMenu.Trigger), 'ContextMenu.Trigger must be inside <ContextMenu>'],
    [show(Slider.Thumb), 'Slider.Thumb must be inside <Slider>'],
    [show(Tabs.List), 'Tabs.List must be inside <Tabs>'],
    [show(Collapsible.Trigger), 'Collapsible.Trigger must be inside <Collapsible>'],
    [show(Accordion.Item), 'Accordion.Item must be inside <Accordion>'],
    [() => renderTest(() => Accordion({ type: 'single', get children() { return Accordion.Trigger({}); } })), 'Accordion.Trigger must be inside Accordion.Item'],
    [show(Checkbox.Indicator), 'Checkbox.Indicator must be inside <Checkbox>'],
    [show(Switch.Thumb), 'Switch.Thumb must be inside <Switch>'],
    [show(RadioGroup.Item), 'RadioGroup.Item must be inside <RadioGroup>'],
    [show(RadioGroup.Indicator), 'RadioGroup.Indicator must be inside <RadioGroup.Item>'],
  ]) assert.throws(part, { message });
});
