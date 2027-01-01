import test from 'node:test';
import assert from 'node:assert/strict';
import { requestAnimationFrame, cancelAnimationFrame } from '@lapisui/core';
import { Document } from './dom-fixture.mjs';

test('the Web entry uses browser frame functions installed after import', t => {
  const win = new Document().defaultView;
  const cancelled = [];
  win.cancelAnimationFrame = handle => cancelled.push(handle);
  for (const name of ['requestAnimationFrame', 'cancelAnimationFrame']) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
    globalThis[name] = function (arg) {
      assert.equal(this, globalThis);
      return win[name](arg);
    };
  }
  const times = [];
  const handle = requestAnimationFrame(time => times.push(time));
  assert.deepEqual(times, [123]);
  assert.equal(handle, 1);
  cancelAnimationFrame(handle);
  assert.deepEqual(cancelled, [1]);
});
