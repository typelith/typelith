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

const state = {
  hasWindow: true,
  windowError: '',
  nativeHandle: 0x1234,
  setTitleResult: 1,
  setStateResult: 1,
  stateStatus: 1,
  resizeResult: 1,
  activateResult: true,
  protectResult: 1,
  titleBarResult: true,
  wake: null,
  calls: [],
};

Object.setPrototypeOf(
  LapisCompositor.prototype,
  new Proxy({}, { get: (_, name) => typeof name === 'string' ? () => 0 : undefined }),
);
Object.assign(LapisCompositor.prototype, {
  startNotified(_w, _h, _m, _c, _s, wake) { state.wake = wake; },
  hasWindow() { return state.hasWindow; },
  windowError() { return state.windowError; },
  nativeWindow() { return state.nativeHandle; },
  setCustomTitleBar(on) { state.calls.push(['customTitleBar', on]); },
  setTitle(title) { state.calls.push(['setTitle', title]); return state.setTitleResult; },
  setWindowState(code) { state.calls.push(['setWindowState', code]); return state.setStateResult; },
  windowStateStatus() { return state.stateStatus; },
  resizeWindow(w, h) { state.calls.push(['resizeWindow', w, h]); return state.resizeResult; },
  activate(hasAction, token) { state.calls.push(['activate', hasAction, token]); return state.activateResult; },
  protectFromCapture(on) { state.calls.push(['protectFromCapture', on]); return state.protectResult; },
  titleBar(ask) { state.calls.push(['titleBar', ask]); return state.titleBarResult; },
});

const { PlatformError, View, Window, render } = await import('../../dist/index.js');
const { activeWindow, nativeWindow, windowClosing } = await import('../../dist/window-runtime.js');
const { bindWindowDriver, createSurfaceWindow, finishWindow, requestWindowClose, surfaceOwners } = await import('../../dist/window/owner.js');

function resetState() {
  Object.assign(state, {
    hasWindow: true,
    windowError: '',
    nativeHandle: 0x1234,
    setTitleResult: 1,
    setStateResult: 1,
    stateStatus: 1,
    resizeResult: 1,
    activateResult: true,
    protectResult: 1,
    titleBarResult: true,
    wake: null,
  });
  state.calls.length = 0;
}

test('native render requires a NativeElement target', () => {
  assert.throws(() => render(() => View({}), /** @type {any} */ ({})), TypeError);
});

test('onClose veto is synchronous, throwing guards prevent close, unsubscribe rearms close, and async confirmation closes only its surface', async () => {
  const first = createSurfaceWindow(), second = createSurfaceWindow();
  const context = new AsyncLocalStorage();
  const savedContext = surfaceOwners.context;
  surfaceOwners.context = context;
  let asked = 0, cancelled = 0, firstClosed = 0, secondClosed = 0;
  bindWindowDriver(first, { close: () => { firstClosed++; finishWindow(first); } });
  bindWindowDriver(second, { close: () => { secondClosed++; finishWindow(second); } });
  try {
    const win = context.run({ window: first }, activeWindow);
    assert.equal(win, first);
    const decision = Promise.withResolvers();
    const offAsync = win.onClose(async request => {
      asked++;
      request.preventDefault();
      if (await decision.promise) win.close();
    });
    assert.equal(requestWindowClose(first, () => cancelled++), true);
    assert.equal(cancelled, 1);
    assert.equal(firstClosed, 0);

    await context.run({ window: second }, async () => {
      decision.resolve(true);
      await win.closed;
      win.close();
      assert.equal(secondClosed, 0);
      assert.equal(activeWindow(), second);
    });
    offAsync();
    assert.deepEqual([asked, firstClosed, secondClosed], [1, 1, 0]);

    // Throwing guard also prevents close; unsubscribe rearms default close
    let secondCancelled = 0;
    const offThrow = second.onClose(() => { throw new Error('guard failure'); });
    assert.equal(requestWindowClose(second, () => secondCancelled++), true);
    assert.equal(secondCancelled, 1);
    assert.equal(secondClosed, 0);
    offThrow();

    const offVeto = second.onClose(req => req.preventDefault());
    assert.equal(requestWindowClose(second, () => secondCancelled++), true);
    assert.equal(secondCancelled, 2);
    offVeto();
    assert.equal(requestWindowClose(second, () => assert.fail('unexpected cancel')), false);
    assert.equal(secondClosed, 1);
    await second.closed;
  } finally {
    surfaceOwners.context = savedContext;
  }
});

test('native Window.open opens single window, refuses second while open, forwards platform controls and reopens after close', async () => {
  resetState();
  assert.equal(Window.canOpen, true);

  let mountedWin;
  const win = Window.open(w => {
    mountedWin = [w, Window.current, Window.main];
    return View({});
  }, { title: '会话 1', width: 640, height: 480, url: '/docs/intro?page=2' });

  assert.equal(Window.canOpen, false);
  await win.opened;
  assert.deepEqual(mountedWin, [win, win, win]);
  assert.equal(Window.main, win);
  assert.deepEqual(Window.all, [win]);
  assert.equal(win.url.pathname, '/docs/intro');
  assert.equal(win.url.search, '?page=2');
  assert.equal(win.title, '会话 1');
  assert.equal(nativeWindow(win), 0x1234n);
  const closing = windowClosing(win);
  assert.equal(closing?.aborted, false);

  // Second open while open rejects with NOT_IMPLEMENTED
  const second = Window.open({ title: 'Second' });
  await assert.rejects(second.opened, err => err instanceof PlatformError && err.code === 'NOT_IMPLEMENTED');
  await second.closed;
  assert.equal(Window.main, win);
  assert.deepEqual(Window.all, [win]);

  // Title getter/setter and refusals
  state.calls.length = 0;
  win.title = 'Renamed';
  assert.equal(win.title, 'Renamed');
  state.setTitleResult = 2;
  assert.throws(() => { win.title = 'x'; }, { code: 'NOT_IMPLEMENTED' });
  state.setTitleResult = 0;
  assert.throws(() => { win.title = 'x'; }, { code: 'INTERNAL' });
  state.setTitleResult = 1;

  // setState and resize
  await win.setState('maximized');
  await win.setState('minimized');
  await win.setState('fullscreen');
  await win.setState('normal');
  await win.resize(800, 600);
  state.setStateResult = 2;
  await assert.rejects(win.setState('fullscreen'), { code: 'NOT_IMPLEMENTED' });
  state.setStateResult = 0;
  await assert.rejects(win.setState('fullscreen'), { code: 'INTERNAL' });
  state.resizeResult = 2;
  await assert.rejects(win.resize(400, 300), { code: 'NOT_IMPLEMENTED' });
  state.resizeResult = 0;
  await assert.rejects(win.resize(400, 300), { code: 'INTERNAL' });

  // A change that is under way: setState waits for its end.
  state.setStateResult = 3;
  state.stateStatus = 3;
  let settled = false;
  const inFlight = win.setState('fullscreen').then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, 'in-flight transition does not resolve early');
  state.stateStatus = 1;
  state.wake?.();
  await inFlight;
  assert.equal(settled, true);

  state.stateStatus = 3;
  const failing = win.setState('fullscreen');
  state.stateStatus = 0;
  state.wake?.();
  await assert.rejects(failing, { code: 'INTERNAL' });
  state.setStateResult = 1;

  // Capture protection
  assert.equal(await win.protectFromCapture(true), 'enforced');
  state.protectResult = 2;
  assert.equal(await win.protectFromCapture(true), 'limited');
  state.protectResult = 0;
  await assert.rejects(win.protectFromCapture(true), { code: 'UNSUPPORTED_OS' });
  state.protectResult = 3;
  await assert.rejects(win.protectFromCapture(true), { code: 'INTERNAL' });

  // Title bar controls and activation
  await win.beginMove();
  await win.showMenu();
  state.titleBarResult = false;
  await assert.rejects(win.beginMove(), { code: 'UNSUPPORTED_OS' });
  await assert.rejects(win.showMenu(), { code: 'UNSUPPORTED_OS' });

  await win.activate({ activationToken: 'tok-1' });
  await win.activate({});
  await win.activate();
  state.activateResult = false;
  await assert.rejects(win.activate({}), { code: 'UNSUPPORTED_OS' });

  assert.deepEqual(state.calls, [
    ['setTitle', 'Renamed'],
    ['setTitle', 'x'],
    ['setTitle', 'x'],
    ['setWindowState', 1],
    ['setWindowState', 2],
    ['setWindowState', 3],
    ['setWindowState', 0],
    ['resizeWindow', 800, 600],
    ['setWindowState', 3],
    ['setWindowState', 3],
    ['resizeWindow', 400, 300],
    ['resizeWindow', 400, 300],
    ['setWindowState', 3],
    ['setWindowState', 3],
    ['protectFromCapture', true],
    ['protectFromCapture', true],
    ['protectFromCapture', true],
    ['protectFromCapture', true],
    ['titleBar', 0],
    ['titleBar', 1],
    ['titleBar', 0],
    ['titleBar', 1],
    ['activate', true, 'tok-1'],
    ['activate', true, ''],
    ['activate', false, ''],
    ['activate', true, ''],
  ]);

  win.close();
  await win.closed;
  assert.equal(closing?.aborted, true);
  assert.equal(Window.main, null);
  assert.deepEqual(Window.all, []);
  assert.equal(Window.canOpen, true);

  // customTitleBar refusal via windowError
  resetState();
  state.windowError = 'UNSUPPORTED_OS:customTitleBar is not supported on this platform';
  const refused = Window.open({ customTitleBar: true });
  await assert.rejects(refused.opened, err => err instanceof PlatformError && err.code === 'UNSUPPORTED_OS');
  await refused.closed;
  assert.equal(Window.canOpen, true);
  assert.deepEqual(Window.all, []);
});
