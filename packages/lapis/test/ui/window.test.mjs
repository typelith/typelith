import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformError, Text, View, Window } from '../../dist/index.js';
import { PlatformError as CapabilityPlatformError } from '../../../lapis-capability-types/src/index.ts';
import { effect } from '../../dist/signals/index.js';
import { Document } from './dom-fixture.mjs';

function makePopupTarget() {
  let width = 320, height = 240, fullscreen = null;
  const doc = Object.defineProperties(new EventTarget(), Object.getOwnPropertyDescriptors({
    title: '',
    readyState: 'complete',
    get fullscreenElement() { return fullscreen; },
    documentElement: {
      async requestFullscreen() {
        fullscreen = this;
        doc.dispatchEvent(new Event('fullscreenchange'));
      },
    },
    async exitFullscreen() {
      fullscreen = null;
      doc.dispatchEvent(new Event('fullscreenchange'));
    },
  }));
  return Object.defineProperties(new EventTarget(), Object.getOwnPropertyDescriptors({
    document: doc,
    closed: false,
    get innerWidth() { return width; },
    get innerHeight() { return height; },
    location: {
      href: 'about:blank',
      replace(href) { this.href = href; },
    },
    resizeTo(w, h) {
      width = w;
      height = h;
      this.dispatchEvent(new Event('resize'));
    },
    focus() { this.focused = true; },
    close() { this.closed = true; },
  }));
}

function installBrowserPage(t) {
  const doc = new Document();
  const docEvents = new EventTarget();
  doc.documentElement = doc.createElement('html');
  doc.addEventListener = docEvents.addEventListener.bind(docEvents);
  doc.removeEventListener = docEvents.removeEventListener.bind(docEvents);
  doc.emit = type => docEvents.dispatchEvent(new Event(type));
  let fullscreen = null;
  Object.defineProperty(doc, 'fullscreenElement', {
    configurable: true,
    get: () => fullscreen,
  });
  doc.documentElement.requestFullscreen = async () => {
    fullscreen = doc.documentElement;
    doc.emit('fullscreenchange');
  };
  doc.exitFullscreen = async () => {
    fullscreen = null;
    doc.emit('fullscreenchange');
  };
  const child = makePopupTarget();
  const page = Object.assign(new EventTarget(), doc.defaultView, {
    document: doc,
    location: new URL('https://app.example/start'),
    open(...args) {
      child.args = args;
      return child;
    },
    focus() { this.focused = true; },
    close() { assert.fail('borrowed page window closed'); },
  });
  doc.defaultView = page;
  const savedWindow = globalThis.window;
  const hadWindow = 'window' in globalThis;
  globalThis.window = page;
  t.after(() => {
    for (const w of Window.all) w.close();
    if (hadWindow) globalThis.window = savedWindow;
    else delete globalThis.window;
  });
  return { doc, page, child };
}

test('Window.open requires an initial view and forbids direct construction', () => {
  assert.throws(() => new Window(), TypeError);
  assert.throws(() => Window.open(), TypeError);
  assert.throws(() => Window.open({ url: '/detail' }), TypeError);
  assert.throws(() => Window.open(/** @type {any} */ ('invalid')), TypeError);
});

test('a failing view is not retained and releases the page claim, and closing main releases the page claim for a new view', async t => {
  installBrowserPage(t);
  const failed = Window.open(() => { throw new Error('render failed'); });
  await assert.rejects(failed.opened, { code: 'INTERNAL' });
  await failed.closed;
  assert.equal(Window.main, null);
  assert.throws(() => Window.open(), TypeError, 'failed view must not be retained');

  const first = Window.open(() => Text({ children: 'First' }));
  const next = Window.open(); // at once, before the first says that it is open
  next.close();
  await first.opened;
  assert.equal(Window.main, first);
  first.close();
  await first.closed;
  assert.equal(Window.main, null);

  // Closing the page window releases the page so a new Window.open(view) can mount again.
  const second = Window.open(() => Text({ children: 'Second' }));
  await second.opened;
  assert.equal(Window.main, second);
  second.close();
  await second.closed;
});

test('first Window.open on Web mounts into document.body without disturbing existing nodes, tracks state and releases cleanly', async t => {
  const { doc, page } = installBrowserPage(t);
  const existing = doc.createElement('header');
  existing.setAttribute('id', 'shell');
  doc.body.insertBefore(existing, null);

  assert.equal(Window.canOpen, true);
  assert.equal(Window.main, null);

  const states = [];
  let seenInside;
  let staticArea;
  const win = Window.open(w => {
    seenInside = [w, Window.current, Window.main];
    staticArea = Window.titleBarArea;
    effect(() => { states.push(Window.state); });
    return View({ id: 'app-root', children: Text({ children: 'Hello' }) });
  }, { title: 'Inbox', width: 480, height: 320 });

  await win.opened;
  assert.equal(Window.main, win);
  assert.deepEqual(Window.all, [win]);
  assert.deepEqual(seenInside, [win, win, win]);
  assert.deepEqual(staticArea, { left: 0, right: 0, height: 0 });
  assert.deepEqual(win.titleBarArea, { left: 0, right: 0, height: 0 });
  assert.equal(existing.parentNode, doc.body);
  assert.equal(doc.title, 'Inbox');
  assert.equal(win.title, 'Inbox');
  assert.equal(win.url.href, 'https://app.example/start');

  win.title = 'Drafts';
  assert.equal(doc.title, 'Drafts');
  assert.equal(win.title, 'Drafts');

  await assert.rejects(win.protectFromCapture(true), err => err instanceof PlatformError && err.code === 'UNSUPPORTED_OS');
  await assert.rejects(win.beginMove(), { code: 'UNSUPPORTED_OS' });
  await assert.rejects(win.showMenu(), { code: 'UNSUPPORTED_OS' });
  await assert.rejects(win.activate(), { code: 'UNSUPPORTED_OPTION' });
  assert.equal(page.focused, undefined);
  await win.activate({});
  assert.equal(page.focused, true);

  await assert.rejects(win.resize(0, 100), { code: 'UNSUPPORTED_OPTION' });
  await assert.rejects(win.resize(400, 300), { code: 'UNSUPPORTED_OS' });
  await assert.rejects(win.setState(/** @type {any} */ ('bogus')), { code: 'UNSUPPORTED_OPTION' });
  await assert.rejects(win.setState('maximized'), { code: 'UNSUPPORTED_OS' });
  await assert.rejects(win.setState('minimized'), { code: 'UNSUPPORTED_OS' });

  assert.equal(win.state, 'normal');
  await win.setState('fullscreen');
  assert.equal(win.state, 'fullscreen');
  await win.setState('normal');
  assert.equal(win.state, 'normal');
  assert.deepEqual(states, ['normal', 'fullscreen', 'normal']);

  win.close();
  await win.closed;
  assert.equal(Window.main, null);
  assert.deepEqual(Window.all, []);
  assert.equal(existing.parentNode, doc.body);
  assert.equal(doc.body.childNodes.includes(existing), true);

  assert.throws(() => { win.title = 'late'; }, err => err instanceof PlatformError && err.code === 'SYSTEM_POLICY');
  await assert.rejects(win.activate({}), { code: 'SYSTEM_POLICY' });
  await assert.rejects(win.setState('normal'), { code: 'SYSTEM_POLICY' });
  await assert.rejects(win.resize(200, 200), { code: 'SYSTEM_POLICY' });
  await assert.rejects(win.protectFromCapture(false), { code: 'SYSTEM_POLICY' });
  await assert.rejects(win.beginMove(), { code: 'SYSTEM_POLICY' });
  await assert.rejects(win.showMenu(), { code: 'SYSTEM_POLICY' });
});

test('secondary Web Window.open opens same-origin popups even after main closes and rejects view or policy violations', async t => {
  const { page, child } = installBrowserPage(t);
  const main = Window.open(() => View({}));
  await main.opened;
  assert.equal(Window.main, main);

  const withOwnView = Window.open(() => View({}));
  await assert.rejects(withOwnView.opened, err => err instanceof PlatformError && err.code === 'UNSUPPORTED_OPTION');
  await withOwnView.closed;
  assert.equal(Window.main, main);

  // Close main: Window.main becomes null and does not promote later popups, while the retained view still permits Window.open(options).
  main.close();
  await main.closed;
  assert.equal(Window.main, null);

  const popup = Window.open({ url: '/detail', width: 320, height: 240, title: 'Detail' });
  await popup.opened;
  assert.equal(Window.main, null);
  assert.deepEqual(Window.all, [popup]);
  assert.deepEqual(child.args, ['about:blank', '_blank', 'width=320,height=240']);
  assert.equal(child.location.href, 'https://app.example/detail');
  assert.equal(child.opener, null);
  assert.equal(child.document.title, 'Detail');
  assert.equal(popup.title, 'Detail');
  assert.equal(popup.url.href, 'https://app.example/detail');

  await popup.resize(500, 360);
  assert.equal(popup.innerWidth, 500);
  assert.equal(popup.innerHeight, 360);

  await popup.setState('fullscreen');
  assert.equal(popup.state, 'fullscreen');
  await popup.setState('normal');
  assert.equal(popup.state, 'normal');

  popup.close();
  await popup.closed;
  assert.equal(child.closed, true);
  assert.deepEqual(Window.all, []);

  page.open = () => null;
  for (const options of [
    { url: 'https://other.example' },
    { url: 'javascript:void(0)' },
    { width: -1 },
    { height: 1.5 },
  ]) {
    await assert.rejects(Window.open(options).opened, { code: 'UNSUPPORTED_OPTION' });
  }
  await assert.rejects(Window.open({ customTitleBar: true }).opened, { code: 'UNSUPPORTED_OS' });
  await assert.rejects(Window.open().opened, { code: 'SYSTEM_POLICY' });
});

test('popup close during navigation cancels opened, user close resolves closed, and beforeunload guards work synchronously', { timeout: 3000 }, async t => {
  const { page } = installBrowserPage(t);
  await Window.open(() => View({})).opened;

  // User closes popup during navigation
  page.open = () => {
    const c = makePopupTarget();
    c.location.replace = () => c.close();
    return c;
  };
  await assert.rejects(Window.open({ url: '/inbox' }).opened, { code: 'USER_CANCELLED' });

  // Program closes popup before navigation finishes: opened rejects with SYSTEM_POLICY, and silent when unobserved
  const errors = [];
  t.mock.method(console, 'error', (...args) => { errors.push(args); });
  page.open = () => {
    const c = makePopupTarget();
    c.location.replace = () => {};
    return c;
  };
  const silentEarly = Window.open({ url: '/pending' });
  silentEarly.close();
  await silentEarly.closed;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(errors, []);

  const observedEarly = Window.open({ url: '/pending' });
  observedEarly.close();
  await assert.rejects(
    observedEarly.opened,
    err => err instanceof CapabilityPlatformError
      && err.code === 'SYSTEM_POLICY'
      && err.message === 'the window was closed before it opened',
  );
  await observedEarly.closed;
  assert.deepEqual(errors, []);

  // User closes open popup directly
  let livePopup;
  page.open = () => {
    livePopup = makePopupTarget();
    return livePopup;
  };
  const watched = Window.open();
  await watched.opened;
  assert.equal(livePopup.location.href, 'https://app.example/start', 'popup without url navigates to the app page instead of staying on about:blank');
  livePopup.close();
  await watched.closed;

  // beforeunload synchronous veto, throwing guard veto, unsubscribe and close() bypass
  const guarded = Window.open();
  await guarded.opened;
  let calls = 0;
  let captured;
  const off = guarded.onClose(request => {
    calls++;
    captured = request;
    assert.equal(request.type, 'close-requested');
    request.preventDefault();
    assert.equal(request.defaultPrevented, true);
  });
  assert.equal(livePopup.dispatchEvent(new Event('beforeunload', { cancelable: true })), false);
  assert.equal(livePopup.closed, false);
  off();
  captured.preventDefault();
  assert.equal(livePopup.dispatchEvent(new Event('beforeunload', { cancelable: true })), true);
  assert.equal(calls, 1);
  guarded.close();
  await guarded.closed;
  assert.equal(livePopup.closed, true);
});

test('next Window.open with a view while Window.main is null becomes main, and unobserved opened failure prints without unhandled rejection', async t => {
  installBrowserPage(t);
  const errors = [];
  t.mock.method(console, 'error', (...args) => { errors.push(args); });

  assert.equal(PlatformError, CapabilityPlatformError);
  // Unobserved opened rejection (customTitleBar on Web)
  Window.open(() => View({}), { customTitleBar: true });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(errors.length, 1);
  assert.ok(errors[0][0] instanceof CapabilityPlatformError);
  assert.equal(errors[0][0].code, 'UNSUPPORTED_OS');
  assert.equal(Window.main, null);

  // Next open with a view on the page becomes Window.main
  const main = Window.open(() => Text({ children: 'Replaced' }));
  await main.opened;
  assert.equal(Window.main, main);
  main.close();
  await main.closed;
});
