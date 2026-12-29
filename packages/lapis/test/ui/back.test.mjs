// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { signal } from '../../dist/signals/index.js';
import { back as backPage, Show, View, Input } from '../../dist/index.js';
import { RetainedSlot, bindBack } from '../../dist/bridge.js';
import { renderTest } from '../../dist/testing.js';
import { dismiss } from '../../../lapis-primitives/dist/components/behaviors.js';

test('back cancels pinyin, dismisses only the top layer, then focused child, active tab and OS', () => {
  const seen = [], popup = signal(true), dialog = signal(true);
  const layer = (name, open) => Show({
    get when() { return open.value; },
    children: View({id:name, use:dismiss((reason, event) => {
      assert.equal(reason, 'escape');
      assert.equal(event.type, 'back');
      seen.push(name);
      open.value = false;
    })}),
  });
  const app = renderTest(() => View({id:'tab', children:[
    View({id:'nested', children:Input({id:'ime'})}),
    layer('popup', popup), layer('dialog', dialog),
  ]}));
  const view = id => app.find(View, {id}).element;
  const off = bindBack(view('tab'), 'tab', () => seen.push('tab'));
  const child = bindBack(view('nested'), 'nested', () => seen.push('child'), true);
  const field = app.find(Input, {id:'ime'});
  field.focus();
  field.ime().compose('ni');
  const back = () => app.host.back.dispatch({kind:'BackInvoke', progress:0, edge:'left'});
  assert.equal(back(), true);
  assert.equal(field.element.value, '');
  assert.deepEqual(seen, []);
  assert.equal(back(), true);
  assert.deepEqual(seen, ['dialog']);
  assert.equal(back(), true);
  assert.deepEqual(seen, ['dialog','popup']);
  assert.equal(back(), true);
  child();
  assert.equal(back(), true);
  off();
  assert.equal(back(), false);
  assert.deepEqual(seen, ['dialog','popup','child','tab']);
  app.dispose();
});

test('gesture stays on focused child, cancels on relocation, never commits to replacement tab', () => {
  const seen = [];
  const app = renderTest(() => [View({id:'left',children:View({id:'page',children:Input({id:'ime'})})}),View({id:'right'})]);
  const view = id => app.find(View, {id}).element;
  const field = app.find(Input,{id:'ime'});
  const off = bindBack(view('right'), 'tab', e => seen.push('tab '+e.kind));
  const child = bindBack(view('left'), 'nested', e => seen.push('child '+e.kind), true);
  const send = kind => app.host.back.dispatch({kind, progress:0.5, edge:'left'});
  field.focus();
  send('BackInvoke'); send('BackBegin'); send('BackProgress');
  const previous = view('left'), slot = new RetainedSlot(view('page'));
  assert.throws(() => slot.relocate(view('page')));
  assert.throws(() => slot.relocate(view('right'), view('left')));
  slot.relocate(view('right'));
  assert.equal(app.host.element(app.host.focused()),field.element);
  assert.equal(send('BackCommit'), false);
  send('BackInvoke');
  assert.deepEqual(seen,['child BackInvoke','child BackBegin','child BackProgress','child BackCancel','tab BackInvoke']);
  child(); off();
  assert.equal(send('BackInvoke'),false);
  app.dispose();
  assert.throws(() => slot.relocate(previous), /not mounted/);
});

test('back(): the page on top takes the gesture, a disabled or unmounted page lets it through', () => {
  const seen = [], dirty = signal(true), open = signal(true);
  const page = (name, enabled) => View({ id: name, use: backPage({
    onBack: () => seen.push(name), onProgress: (p, edge) => seen.push(`${name} ${p} ${edge}`), onCancel: () => seen.push(`${name} cancel`), enabled,
  }) });
  const app = renderTest(() => View({ children: [page('list'), Show({ get when() { return open.value; }, children: page('chat', () => dirty.value) })] }));
  const send = (kind, progress = 0) => app.host.back.dispatch({ kind, progress, edge: 'right' });
  send('BackBegin'); send('BackProgress', 0.5); send('BackCancel');
  assert.deepEqual(seen.splice(0), ['chat 0 right', 'chat 0.5 right', 'chat cancel']);
  send('BackBegin'); send('BackCommit'); send('BackInvoke');
  assert.deepEqual(seen.splice(0), ['chat 0 right', 'chat', 'chat']);
  dirty.value = false;
  send('BackInvoke');
  assert.deepEqual(seen.splice(0), ['list']);
  dirty.value = true;
  open.value = false;
  send('BackInvoke');
  assert.deepEqual(seen.splice(0), ['list']);
  app.dispose();
  assert.equal(send('BackInvoke'), false);
});

test('back(): a page that goes off and on again stays under the pages mounted after it', () => {
  const seen = [], on = signal(true);
  const page = (name, enabled) => View({ id: name, use: backPage({ onBack: () => seen.push(name), enabled }) });
  const app = renderTest(() => View({ children: [page('under', () => on.value), page('over')] }));
  on.value = false; on.value = true;
  app.host.back.dispatch({ kind: 'BackInvoke', progress: 0, edge: 'left' });
  assert.deepEqual(seen, ['over']);
  app.dispose();
});
