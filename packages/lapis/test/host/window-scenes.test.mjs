import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { LapisCompositor } from './native-double.mjs';

registerHooks({
  resolve(specifier, context, next) {
    const mapped = {
      'lith:process': '../../../host-node/src/lith/process.mjs',
      'lith:native:lapis': './native-double.mjs',
      '#host': '../../dist/native.js',
      '#values-backend': '../../dist/host/native/values-native.js',
    }[specifier];
    return mapped === undefined
      ? next(specifier, context)
      : { url: new URL(mapped, import.meta.url).href, shortCircuit: true };
  },
});
globalThis.AsyncLocalStorage = AsyncLocalStorage;

let notifyScene;
const selectedScenes = [];
Object.setPrototypeOf(
  LapisCompositor.prototype,
  new Proxy({}, { get: (_, name) => typeof name === 'string' ? () => 0 : undefined }),
);
Object.assign(LapisCompositor.prototype, {
  watchScenes(cb) {
    notifyScene = cb;
    cb(1);
    return true;
  },
  selectScene(id) { selectedScenes.push(id); },
  startNotified() {},
  hasWindow() { return true; },
  windowError() { return ''; },
});

const { PlatformError, View, Window } = await import('../../dist/index.js');

test('UIKit scenes run the main window view with their own Window instances and never promote another window to main', async () => {
  const mounted = [];
  const first = Window.open(win => {
    mounted.push(win);
    return View({});
  });

  await first.opened;
  assert.equal(Window.main, first);
  assert.deepEqual(Window.all, [first]);
  assert.deepEqual(selectedScenes, [1]);

  // System connects a second UIKit scene
  notifyScene(2);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(mounted.length, 2);
  const second = mounted[1];
  assert.notEqual(second, first);
  await second.opened;
  assert.equal(Window.main, first);
  assert.deepEqual(Window.all, [first, second]);
  assert.deepEqual(selectedScenes, [1, 2]);

  // Disconnecting the main scene sets Window.main to null without promoting the second scene
  notifyScene(-1);
  await first.closed;
  assert.equal(Window.main, null);
  assert.deepEqual(Window.all, [second]);

  // Disconnecting the second scene ends it cleanly
  notifyScene(-2);
  await second.closed;
  assert.deepEqual(Window.all, []);

  // Closing a window before its scene arrives rejects opened with SYSTEM_POLICY and logs nothing when unobserved
  const errors = [];
  const origError = console.error;
  console.error = (...args) => { errors.push(args); };
  try {
    const silent = Window.open(() => View({}));
    silent.close();
    await silent.closed;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(errors, []);

    const observed = Window.open(() => View({}));
    observed.close();
    await assert.rejects(
      observed.opened,
      err => err instanceof PlatformError
        && err.code === 'SYSTEM_POLICY'
        && err.message === 'the window was closed before it opened',
    );
    await observed.closed;
    assert.deepEqual(errors, []);
  } finally {
    console.error = origError;
  }
});
