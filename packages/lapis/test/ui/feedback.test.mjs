// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, haptic, supportsHaptic, supportsMenuBar, setMenuBar } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { hapticKinds } from '../../src/host/native/native-menu.ts';

test('semantic haptics use the event root and respect live reduced motion', () => {
  const kinds = ['selection','impact-light','impact-medium','impact-heavy','success','warning','error'];
  assert.deepEqual(hapticKinds,kinds);
  assert.equal(supportsHaptic(),false);
  haptic('success');
  const app = renderTest(() => {
    assert.equal(supportsHaptic(),true);
    assert.equal(supportsMenuBar(),false);
    setMenuBar([], () => assert.fail())();
    return View({onClick: () => { for (const kind of kinds) haptic(kind); }});
  });
  const other = renderTest(() => View({}));
  try {
    app.find('view').click();
    assert.deepEqual(app.haptics,kinds);
    app.setWindow({reducedMotion:true});
    app.find('view').click();
    assert.deepEqual(app.haptics,kinds);
    assert.deepEqual(other.haptics,[]);
  } finally { app.dispose(); other.dispose(); }
});

test('Web reports unsupported routes and returns an idempotent bar disposer', async () => {
  const { Document } = await import('./dom-fixture.mjs');
  const { render } = await import('../../dist/index.js');
  const doc = new Document(), root = doc.createElement('main');
  doc.body.insertBefore(root, null);
  const app = render(() => {
    assert.equal(supportsMenuBar(),false);
    assert.equal(supportsHaptic(),false);
    haptic('selection');
    const clear = setMenuBar([{kind:'item',id:'x',title:'X'}], () => assert.fail());
    clear(); clear();
    return View({});
  }, root);
  app.dispose();
});
