import test from 'node:test';
import assert from 'node:assert/strict';
import { loadNative } from './load-native.mjs';
import { Document } from '../ui/dom-fixture.mjs';

const { disposeNativeSession } = await loadNative();
const D = await import('../../dist/host/native/session.js');
const I = await import('../../dist/host/input/input.js');
const E = await import('../../dist/host/protocol/dispatch.js');
const { NativeHost } = await import('../../dist/host/native/adapter.js');
const { WebHost } = await import('../../dist/host/web/web.js');
const { TestingHost } = await import('../../dist/host/testing/testing.js');

function fixture(t, kind) {
  if (kind === 'native') {
    const root = D.createElement(1), child = D.createElement(1);
    D.insert(root, child, 0);
    const host = new NativeHost(root);
    t.after(() => { host.dispose(); disposeNativeSession(); });
    const fire = type => {
      if (type === 'beforeinput') return !I.emit(child, type);
      const code = type === 'focus' ? 11 : 0;
      return !I.dispatchEvent(code, E.newEvent(code, child, 0, 0), false);
    };
    return { host, root, child, fire };
  }
  const web = kind === 'web', doc = new Document();
  const host = web ? new WebHost(doc.body) : new TestingHost();
  const child = host.createElement('view'), root = web ? doc.body : 0;
  host.insert(root, child, null);
  t.after(() => host.dispose());
  const fire = type => (web ? child.fire(type, new Event(type, { bubbles: type !== 'focus', cancelable: type !== 'focus' }))
    : host.fire(child, type)).defaultPrevented;
  return { host, root, child, fire };
}

for (const kind of ['native', 'web', 'testing']) {
  test(kind + ' dispatch snapshots listeners and clears currentTarget', t => {
    const { host, root, child, fire } = fixture(t, kind);
    const log = [];
    let first;
    const removeSelf = e => {
      first = e;
      if (kind === 'native') host.unlisten(child, 'click', removeSelf);
      else host.events.unlisten(child, 'click', removeSelf);
      log.push('self');
    };
    host.listen(child, 'click', removeSelf);
    host.listen(child, 'click', e => log.push(e.currentTarget === host.element(child)));
    host.listen(root, 'click', e => log.push(e === first ? 'same' : 'new'));
    host.listen(root, 'focus', () => assert.fail('focus bubbled'));
    host.listen(child, 'focus', e => { log.push('focus'); e.preventDefault(); });
    assert.equal(fire('focus'), false);
    fire('click');
    assert.equal(first.currentTarget, null);
    fire('click');
    assert.deepEqual(log, ['focus', 'self', true, 'same', true, 'new']);
  });

  test(kind + ' immediate stop cancels later listeners and bubbling', t => {
    const { host, root, child, fire } = fixture(t, kind);
    host.listen(root, 'click', () => assert.fail('bubbled'));
    host.listen(child, 'click', e => { e.preventDefault(); e.stopImmediatePropagation(); });
    host.listen(child, 'click', () => assert.fail('later listener ran'));
    assert.equal(fire('click'), true);
  });

  test(kind + ' cancelable beforeinput reaches the parent', t => {
    const { host, root, fire } = fixture(t, kind);
    host.listen(root, 'beforeinput', e => { assert.equal(e.cancelable, true); e.preventDefault(); });
    assert.equal(fire('beforeinput'), true);
  });

  test(kind + ' capture and release use the requested pointer id', t => {
    const { host, root, child } = fixture(t, kind);
    const a = host.element(child), b = host.element(root);
    if (kind === 'native') {
      for (const id of [7, 12]) I.pointerTrack(id).buttons = 1;
    }
    a.setPointerCapture(7);
    b.setPointerCapture(12);
    a.releasePointerCapture(12);
    assert.equal(a.hasPointerCapture(7), true);
    assert.equal(a.hasPointerCapture(12), false);
    assert.equal(b.hasPointerCapture(12), true);
    assert.equal(b.hasPointerCapture(7), false);
    b.releasePointerCapture(12);
    assert.equal(b.hasPointerCapture(12), false);
    assert.equal(a.hasPointerCapture(7), true);
  });
}

test('a disabled button traces direct dispatch without delivering the click', t => {
  const { host, child } = fixture(t, 'native');
  host.setAttribute(child, 'disabled', '');
  let delivered = 0;
  host.element(child).addEventListener('click', () => { delivered++; });
  const calls = [];
  D.setNodeTrace((op, args) => calls.push([op, ...args]));
  t.after(() => D.setNodeTrace(undefined));
  I.dispatch(child, 0);
  assert.equal(delivered, 0);
  assert.deepEqual(calls, [['dispatch', child, 0]]);
});
