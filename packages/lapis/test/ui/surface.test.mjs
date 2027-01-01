import test from 'node:test';
import assert from 'node:assert/strict';
import { Link, render, renderScenes, requestAnimationFrame, cancelAnimationFrame } from '@lapisui/core';
import { renderTest, renderNativeTest } from '@lapisui/core/testing';
import * as registrations from '@lapisui/core/compiler-runtime';

test('the Node timer calls each pending callback once with the time when it fires', async t => {
  // Use real timers so clearTimeout accepts the numeric handle of a Node timer.
  const schedule = t.mock.method(globalThis, 'setTimeout');
  let now = 107.5;
  t.mock.method(performance, 'now', () => now);
  const times = [];
  const handle = requestAnimationFrame(() => times.push('cancelled'));
  assert.equal(typeof handle, 'number');
  cancelAnimationFrame(handle);
  requestAnimationFrame(time => times.push(time));
  assert.deepEqual(times, []);
  assert.deepEqual(schedule.mock.calls.map(call => call.arguments[1]), [16, 16]);
  now = 123.5;
  await new Promise(resolve => setTimeout(resolve, 16));
  assert.deepEqual(times, [123.5]);
  await new Promise(resolve => setTimeout(resolve, 16));
  assert.deepEqual(times, [123.5]);
});

test('web compiler-runtime exposes only compiler-emitted entry points (registrations, recipe decoder, the Web spread merge) and never substitutes a simulated native surface', () => {
  assert.deepEqual(Object.keys(registrations).sort(), ['componentChild', 'hostProps', 'mergeProps', 'recipeFromJSON', 'registerWebClasses', 'registerWebFonts', 'restProps']);
  assert.throws(() => render(() => null), /DOM target/);
  assert.throws(() => renderNativeTest(() => null), /native Lapis runtime/);
  assert.throws(() => renderScenes(() => () => null), /native scene host/);
});

test('link activation belongs to the render root and respects cancellation', () => {
  const calls = [];
  const mount = name => renderTest(() => [
    Link({id:'ok',href:'/home'}),
    Link({id:'cancel',href:'/cancel',onClick:e=>e.preventDefault()}),
    Link({id:'off',href:'/disabled',disabled:true}),
  ], {links:{activate:href=>calls.push(name+href)}});
  const a = mount('a'), b = mount('b');
  for (const app of [b,a]) {
    for (const id of ['ok','cancel','off']) app.find(Link,{id}).click();
    app.dispose();
  }
  assert.deepEqual(calls, ['b/home','a/home']);
});
