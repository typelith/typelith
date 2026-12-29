import test from 'node:test';
import assert from 'node:assert/strict';
import { Input, View } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import { renderTest } from '../../dist/testing.js';
import { computed, defer, effect, signal } from '../../dist/signals/index.js';
import { expression } from '../../dist/runtime/runtime.js';

test('dispose from refresh blur stops the pending rebuild before cleanup', async () => {
  const log = [];
  const app = renderTest(() => {
    log.push('build');
    return Input({ autofocus: true, ref: () => defer(() => log.push('cleanup')),
      onBlur: () => { log.push('blur'); app.dispose(); } });
  });
  app.refresh();
  await Promise.resolve();
  assert.deepEqual(log, ['build', 'blur', 'cleanup']);
  assert.deepEqual(app.host.children(0), []);
});

test('refresh pulls the new formula and callback without changing the input', async () => {
  const a = signal(1), b = signal(3);
  let formula = () => a.value, calls = 0, clicks = 0, step = 1;
  const external = computed(() => { calls++; return formula(); });
  const label = computed(() => 'total ' + external.value);
  const app = renderTest(() => {
    const increment = step;
    return Button({ onClick: () => clicks += increment, children: expression(() => label.value) });
  });
  assert.equal(app.find('button').text, 'total 1');
  step = 2;
  formula = () => 2 * b.value;
  app.refresh();
  await Promise.resolve();
  assert.equal(app.find('button').text, 'total 6');
  app.find('button').click();
  assert.equal(clicks, 2);
  a.value++;
  assert.equal(calls, 2);
  b.value++;
  assert.equal(app.find('button').text, 'total 8');
  app.dispose();
});

test('asynchronous cleanup must finish before a new subscription can start', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let active = 0, mounts = 0;
  const app = renderTest(() => {
    mounts++;
    active++;
    defer(async () => { await gate; active--; });
    return View({});
  });
  app.refresh();
  await Promise.resolve();
  app.refresh();
  await Promise.resolve();
  assert.deepEqual([active, mounts], [1, 1]);
  release();
  await app.settle();
  assert.deepEqual([active, mounts], [1, 2]);
  await app[Symbol.asyncDispose]();
  assert.equal(active, 0);
});

test('a thousand rebuilds leave one listener, one timer and no stale request', async () => {
  const source = signal(0);
  let writes = 0, ticks = 0, aborts = 0, clicks = 0;
  const jobs = [];
  const app = renderTest(() => {
    effect(() => { if (source.value) writes++; });
    const timer = setInterval(() => ticks++, 10);
    defer(() => clearInterval(timer));
    const data = computed.async(abort => new Promise(resolve => {
      jobs.push(resolve);
      abort.onabort = () => aborts++;
    }));
    return Button({onClick: () => clicks++, children: expression(() => data.value ?? 'pending')});
  });
  try {
    for (let i = 0; i < 1000; i++) { app.refresh(); await Promise.resolve(); }
    assert.equal(aborts, 1000);
    source.value++;
    app.find('button').click();
    assert.deepEqual([writes, clicks], [1, 1]);
    jobs[0]('old');
    await Promise.resolve();
    assert.equal(app.find('button').text, 'pending');
    jobs[1000]('new');
    await Promise.resolve();
    assert.equal(app.find('button').text, 'new');
  } finally { app.dispose(); }
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ticks, 0);
});

test('subscription probe detects an omitted cleanup', async () => {
  async function exercise(cleanup) {
    const listeners = new Set();
    let writes = 0;
    const app = renderTest(() => {
      const listener = () => writes++;
      listeners.add(listener);
      if (cleanup) defer(() => listeners.delete(listener));
      return View({});
    });
    try {
      app.refresh();
      await Promise.resolve();
      for (const fn of listeners) fn();
      assert.equal(writes, 1, 'duplicate write after refresh');
    } finally {
      app.dispose();
      listeners.clear();
    }
  }
  await exercise(true);
  await assert.rejects(exercise(false), /duplicate write after refresh/);
});

test('a cleanup that fails during a rebuild still remounts', async () => {
  let fail = true;
  const app = renderTest(() => {
    defer(() => { if (fail) { fail = false; throw new Error('cleanup failed'); } });
    return View({ id: 'v' });
  });
  app.refresh();
  await assert.rejects(app.settle(), /cleanup failed/);
  assert.equal(app.host.children(0).length, 1);
  app.dispose();
});
