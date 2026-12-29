// In a real browser: the size of a box; a page behind a modal; an input method in a masked field; destructured props; and overlays: sides, flip, fit, arrow, opening and exit animations, two overlays on one element,
// through CSS anchor positioning and again through the TypeScript placement.
//   node test/web/overlays.mjs                 build the page from the packages' dist and test it in Chrome (headless, own profile)
//   node test/web/overlays.mjs --write <dir>   only write the page, to test it on a machine without this checkout:
//   node test/web/overlays.mjs --page <dir>    test a written page
//   --shots <dir>                              also save pictures
// $CHROME names the browser. Without one the run says NOT RUN and checks nothing.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const argument = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : resolve(process.argv[i + 1]); };

const entry = pathToFileURL(join(import.meta.dirname, 'page.js')).href;
/** The modules of the page as Node resolves them, and what each import of theirs names. In a thread of its own: nothing is loaded yet. */
async function graph({ styles, compiled }) {
  const { registerHooks, stripTypeScriptTypes } = await import('node:module');
  const modules = new Map(), imports = new Map(), virtual = 'lapis-virtual:styles', none = 'data:text/javascript,';
  globalThis.window = globalThis;
  registerHooks({
    resolve(id, context, next) {
      const from = context.parentURL;
      const found = id === 'virtual:lapisui/styles' ? { url: virtual, format: 'module', shortCircuit: true } : id.endsWith('.css') ? { url: none, format: 'module', shortCircuit: true }
        : next(id, from === virtual ? { ...context, parentURL: entry } : context);
      if (!imports.has(from)) imports.set(from, new Map());
      imports.get(from).set(id, found.url);
      return found;
    },
    load(url, context, next) {
      const result = compiled.has(url) ? { format: 'module', source: stripTypeScriptTypes(compiled.get(url)), shortCircuit: true } : url === virtual ? { format: 'module', source: styles, shortCircuit: true } : next(url, context);
      modules.set(url, url.endsWith('.ts') ? stripTypeScriptTypes(String(result.source)) : String(result.source));
      return result;
    },
  });
  await import(entry);
  parentPort.postMessage({ modules, imports });
}
/** The page as plain files: its modules, joined by an import map. */
async function write(dir) {
  const { project } = await import('../consumer.mjs');
  const { default: lapis } = await import('@lapisui/compiler/vite');
  const sources = ['../../../lapis/test/fixtures/destructured.tsx', 'classes.tsx'].map(name => join(import.meta.dirname, name));
  const plugin = lapis({ include: sources });
  plugin.configResolved({ root: project, command: 'build' });
  plugin.buildStart.call({});
  const compiled = new Map(sources.map(file => [pathToFileURL(file).href, plugin.transform.call({}, readFileSync(file, 'utf8'), file).code]));
  const load = id => plugin.load(plugin.resolveId(id));
  const { modules, imports } = await new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: { styles: load('virtual:lapisui/styles'), compiled } }).once('message', done).once('error', fail);
  });
  const names = new Map([...modules.keys()].map((url, i) => [url, '/m/' + i + '.js'])), scopes = {};
  mkdirSync(join(dir, 'm'), { recursive: true });
  for (const [url, source] of modules) {
    const name = names.get(url), scope = scopes[name] = {};
    writeFileSync(join(dir, name), source);
    for (const [id, to] of imports.get(url) ?? []) {
      assert.ok(names.has(to), url + ' imports ' + id + ', which is no module for a browser');
      scope[id.startsWith('.') ? new URL(id, 'http://page' + name).pathname : id] = names.get(to);
    }
  }
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>overlays</title><style>body{margin:0}${load('virtual:lapisui/styles.css')}</style><style id="css"></style>
<script>if (location.search === '?fallback') { const has = CSS.supports.bind(CSS); CSS.supports = (...a) => !String(a[0]).startsWith('anchor-name') && has(...a); }</script>
<script type="importmap">${JSON.stringify({ scopes })}</script><div id="root"></div><script type="module" src="${names.get(entry)}"></script>`);
}

function browser() {
  const names = process.env.CHROME ? [process.env.CHROME] : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  for (const name of names) { const run = spawnSync(name, ['--version'], { encoding: 'utf8' }); if (run.status === 0) return [name, run.stdout.trim()]; }
  return undefined;
}
/** Chrome's DevTools protocol over one page. */
class Devtools {
  #id = 0; #waiting = new Map(); errors = [];
  static async open(socket) {
    const self = new Devtools();
    self.socket = new WebSocket(socket);
    await new Promise((done, fail) => { self.socket.onopen = done; self.socket.onerror = fail; });
    self.socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Runtime.exceptionThrown') self.errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      const wait = self.#waiting.get(message.id);
      if (wait === undefined) return;
      self.#waiting.delete(message.id);
      if (message.error) wait.fail(new Error(message.error.message)); else wait.done(message.result);
    };
    await self.send('Runtime.enable'); await self.send('Page.enable');
    return self;
  }
  send(method, params = {}) { const id = ++this.#id; return new Promise((done, fail) => { this.#waiting.set(id, { done, fail }); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(expression + ': ' + (exceptionDetails.exception?.description ?? exceptionDetails.text));
    return result.value;
  }
  size(width, height, mobile = false) { return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); }
  async load(url) {
    await this.send('Page.navigate', { url });
    for (let i = 0; i < 200; i++) { if (await this.eval('document.readyState === "complete" && window.page?.ready === true')) return; await sleep(50); }
    throw new Error('the page did not start: ' + this.errors.join('\n'));
  }
  async click(x, y) { for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); }
  async tap(x, y) { await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(30); }
  async key(key, code, modifiers = 0) { for (const type of ['rawKeyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers }); }
  async shot(file) { writeFileSync(file, Buffer.from((await this.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
}
const sleep = ms => new Promise(done => setTimeout(done, ms));

const W = 800, H = 600, GAP = 8, PAD = 8, T = [80, 40];
/** Where an overlay of `size` belongs on `side` of the target. */
function placed([x, y, w, h], size, side, align) {
  const along = (start, room, own) => align === 'start' ? start : align === 'end' ? start + room - own : start + (room - own) / 2;
  return side === 'bottom' ? [along(x, w, size[0]), y + h + GAP] : side === 'top' ? [along(x, w, size[0]), y - GAP - size[1]]
    : side === 'right' ? [x + w + GAP, along(y, h, size[1])] : [x - GAP - size[0], along(y, h, size[1])];
}
const near = (actual, expected, what) => assert.ok(actual.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= 0.51), what + ': ' + actual + ', expected ' + expected);
/** The arrow is in the middle of the target, on the edge of the overlay that faces it, with the outline of that side. */
function arrow(s, what) {
  const [x, y, w, h] = s.overlay, [tx, ty, tw, th] = s.target;
  const at = { bottom: [tx + tw / 2, y], top: [tx + tw / 2, y + h], right: [x, ty + th / 2], left: [x + w, ty + th / 2] }[s.side];
  near(s.arrow, at, what + ': the arrow');
  assert.equal(s.edges, { bottom: 'Top Left', top: 'Right Bottom', right: 'Bottom Left', left: 'Top Right' }[s.side], what + ': its border');
  assert.ok(s.line, what + ': the color of its border');
}

const tests = {
  async 'a QR image has one path, a clear margin and whole pixels in either scheme'(d) {
    try {
      for (const value of ['light','dark']) {
        await d.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
        await d.eval("page.mount('classes', {})");
        const shape = await d.eval(`(() => {
          const svg = document.querySelector('svg[role="img"][aria-label="Ticket"]');
          const path = svg.querySelector('path'), ink = path.getBoundingClientRect(), box = svg.getBoundingClientRect();
          return [svg.querySelectorAll('path').length, getComputedStyle(svg).backgroundColor, getComputedStyle(path).fill,
            box.width, box.height, ink.x-box.x, ink.y-box.y, ink.width, ink.height, path.getAttribute('d').startsWith('M0 0H7v1H0Z')];
        })()`);
        // Version 2-H, five pixels per module, spare pixels split around the square.
        assert.deepEqual(shape, [1, 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 193, 183, 34, 29, 125, 125, true]);
      }
    } finally { await d.send('Emulation.setEmulatedMedia', { features: [] }); }
  },
  async 'a size is that of the whole box, as on native; the author and the rest of the page keep theirs'(d) {
    await d.eval("page.mount('sizes', {})");
    const [actual, expected] = await d.eval('page.sizes()');
    assert.deepEqual(actual, expected);
    assert.deepEqual(await d.eval('page.foreign()'), [120, 120, 120]);
  },
  async 'a border needs only its width, as on native'(d) {
    await d.eval("page.mount('edge', {})");
    assert.deepEqual(await d.eval('page.borders()'), ['2px solid', '0px solid']);
  },
  async 'a list is as wide as its field'(d) {
    await d.eval("page.mount('select', {})");
    await d.click(100, 10);
    const s = await d.eval('page.settled()');
    assert.deepEqual([s.target[2], s.overlay[2]], [240, 240]);
  },
  async 'a button in a sheet hears a click: the sheet takes the pointer only once it drags'(d) {
    await d.eval("page.mount('sheet', {})");
    await d.eval('page.settled(false)');
    await sleep(400);
    const [x, y, w, h] = await d.eval("page.box('inside')");
    await d.click(x + w / 2, y + h / 2);
    assert.equal(await d.eval('page.said()'), 'inside');
  },
  async 'a placeholder is in the muted color'(d) {
    await d.eval("page.mount('field', {})");
    assert.deepEqual(await d.eval('page.colors()'), ['rgb(9, 9, 11)', 'rgb(82, 82, 91)']);
  },
  async 'every placement, on opening'(d, css, shots) {
    for (const side of ['bottom', 'top', 'right', 'left']) for (const align of ['start', 'center', 'end']) {
      const placement = align === 'center' ? side : side + '-' + align;
      await d.eval(`page.mount('popover', ${JSON.stringify({ at: [360, 280], placement })})`);
      await d.click(400, 300); // the trigger, with a real press
      const s = await d.eval('page.settled()'), size = s.overlay.slice(2);
      near(s.overlay.slice(0, 2), placed([360, 280, ...T], size, side, align), placement);
      assert.equal(s.side, side, placement); assert.equal(s.css !== '', css, placement + ': position-area');
      arrow(s, placement);
      if (shots && align === 'center') await d.shot(join(shots, `${css ? 'css' : 'ts'}-${side}.png`));
    }
  },
  async 'flips on opening, in the first frame, and on a scroll'(d) {
    await d.eval(`page.mount('popover', ${JSON.stringify({ at: [360, 540], placement: 'bottom' })})`);
    const frames = await d.eval('page.frames({ open: true }, 120)');
    for (const s of frames) { assert.equal(s.side, 'top'); near(s.overlay.slice(0, 2), placed(s.target, s.overlay.slice(2), 'top', 'center'), 'flipped'); arrow(s, 'flipped'); }
    await d.eval('window.scrollTo(0, 500)');
    let s = await d.eval('page.settled()');
    assert.equal(s.side, 'bottom'); near(s.overlay.slice(0, 2), placed([360, 40, ...T], s.overlay.slice(2), 'bottom', 'center'), 'scrolled'); arrow(s, 'scrolled');
    await d.eval('window.scrollTo(0, 0)');
    s = await d.eval('page.settled()');
    assert.equal(s.side, 'top'); near(s.overlay.slice(0, 2), placed([360, 540, ...T], s.overlay.slice(2), 'top', 'center'), 'scrolled back'); arrow(s, 'scrolled back');
  },
  async 'fit: the longer side, a limit that waits for the end of a scroll, a shorter window'(d, css, shots) {
    const scene = { at: [360, 390], placement: 'bottom', fit: true, size: [160, 2000] }, room = y => y - GAP - PAD; // above the target, the longer side
    await d.eval(`page.mount('popover', ${JSON.stringify(scene)})`);
    await d.eval('window.scrollTo(0, 60)');
    await d.click(400, 350);
    const check = (s, y, what) => {
      assert.equal(s.side, 'top', what); assert.equal(s.target[1], y, what); assert.equal(s.max, room(y) + 'px', what);
      near([s.overlay[1], s.overlay[3]], [PAD, room(y)], what); arrow(s, what);
    };
    let s = await d.eval('page.settled()');
    check(s, 330, 'opened');
    if (shots) await d.shot(join(shots, `${css ? 'css' : 'ts'}-fit.png`));
    // The content scrolls inside; the arrow is outside the scroller, so the half beyond the edge is there.
    const [client, scroll, top] = await d.eval('page.scroller()');
    assert.ok(scroll > client && top > 0, 'the content scrolls: ' + [client, scroll, top]);
    assert.equal(await d.eval(`page.at(${s.arrow[0]}, ${s.arrow[1] + 3})`), 'arrow');
    // Six scroll steps, one a frame: the overlay follows, its limit is a new one 100 ms after the last.
    const steps = await d.eval('page.frames({ scroll: [50, 40, 30, 20, 10, 0] }, 60)');
    assert.deepEqual([...new Set(steps.map(v => v.max))], [room(330) + 'px'], 'the limit while it scrolls');
    assert.ok(new Set(steps.map(v => v.target[1])).size > 3, 'it did scroll');
    for (const v of steps) near([v.overlay[1] + v.overlay[3]], [v.target[1] - GAP], 'beside the target while it scrolls');
    check(await d.eval('page.settled()'), 390, 'after the scroll');
    await d.eval('window.scrollTo(0, 80)');
    check(await d.eval('page.settled()'), 310, 'after a scroll to less room');
    await d.size(W, 420);
    check(await d.eval('page.settled()'), 310, 'in a shorter window');
    await d.eval('window.scrollTo(0, 250)');
    s = await d.eval('page.settled()');
    assert.equal(s.side, 'bottom'); assert.equal(s.max, 420 - PAD - (140 + T[1] + GAP) + 'px'); near([s.overlay[1] + s.overlay[3]], [420 - PAD], 'the other side'); arrow(s, 'the other side');
    await d.size(W, 360);
    s = await d.eval('page.settled()');
    assert.equal(s.max, 360 - PAD - (140 + T[1] + GAP) + 'px'); near([s.overlay[1] + s.overlay[3]], [360 - PAD], 'its window shorter'); arrow(s, 'its window shorter');
    await d.size(W, H);
    // A box that asks for it: the limit is of the content, the overlay with its padding and border still ends at the window's edge.
    await d.eval(`page.mount('popover', ${JSON.stringify({ ...scene, at: [360, 330] })}, '#overlay { box-sizing: content-box }')`);
    await d.eval(`page.set('open', true)`);
    s = await d.eval('page.settled()');
    near([s.overlay[1], s.overlay[3]], [PAD, room(330)], 'as a content-box');
  },
  async 'a modal blocks the page, also what is mounted behind it, until it closes'(d) {
    await d.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await d.eval("page.mount('modal', {})");
    await d.eval("page.set('second', true)");
    for (const shift of [0, 8]) for (let i = 0; i < 3; i++) { await d.key('Tab', 9, shift); assert.ok(!['before', 'after', 'later'].includes(await d.eval('page.focused()')), 'Tab stays out of the page'); }
    for (const x of [50, 150, 250]) await d.click(x, 20);
    assert.equal(await d.eval('page.said()'), '');
    await d.eval("page.set('open', true)");
    await d.eval('page.settled(false)');
    for (const x of [50, 150, 250]) await d.click(x, 20);
    assert.equal(await d.eval('page.said()'), 'before after later');
    await d.key('Tab', 9, 8);
    assert.equal(await d.eval('page.focused()'), 'after');
  },
  async 'a masked field takes what an input method commits, and nothing the mask refuses'(d) {
    await d.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (const [mask, value, [from, to], texts, expected] of [
      ['###', '', [0, 0], ['一', '1'], ['1', 1]],
      ['###', '', [0, 0], ['１２'], ['12', 2]],
      ['###', '1', [1, 1], ['2'], ['12', 2]],
      ['###-####', '123', [3, 3], ['4'], ['123-4', 5]],
      // over a selection
      ['###', '123', [1, 2], ['x', '9'], ['193', 2]],
      ['###', '123', [1, 2], ['2'], ['123', 2]],
      // all of it is refused
      ['###', '1', [1, 1], ['ni', '你'], ['1', 1]],
      ['###', '123', [1, 2], ['你'], ['123', 1, 2]],
      ['###', '123', [3, 3], ['4'], ['123', 3]],
    ]) {
      const what = JSON.stringify([mask, value, from, to, texts]);
      await d.eval(`page.mount('masked', { pattern: '${mask}', value: '${value}' })`);
      await d.eval(`page.select(${from}, ${to})`);
      for (const text of texts) await d.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await d.send('Input.insertText', { text: texts.at(-1) });
      const { field, events } = await d.eval('page.typed()');
      assert.deepEqual(field, expected, what);
      assert.deepEqual([events[0], events.at(-1)], ['compositionstart', expected[0]], what + ': the app sees the result');
    }
  },
  async 'components that destructure their props follow the caller'(d) {
    assert.deepEqual(await d.eval('page.destructured()'), []);
  },
  async 'the parts of a style: each as before when a more general or more specific value goes'(d) {
    await d.eval("page.mount('styled', {}, '#half { opacity: 0.5 }')");
    const steps = [{ flexGrow: 3, borderTopWidth: 5, borderTopLeftRadius: 12 }, { flexGrow: 3, flex: 1, borderTopWidth: 5, borderWidth: 2, borderTopLeftRadius: 12, borderRadius: 6 },
      { flexGrow: 3, flex: 2, borderTopWidth: 5, borderWidth: 3, borderTopLeftRadius: 12, borderRadius: 7 }, { flex: 2, borderWidth: 3, borderRadius: 7 }, {}, { opacity: 'motion' }, {}, { opacity: 'motion' }, { opacity: 0.25 }];
    assert.deepEqual(await d.eval(`page.styled(...${JSON.stringify(steps)})`), [
      '3,1,auto | 5px,,, | 12px,0px,0px,0px | 0.5',
      '3,1,0% | 5px,2px,2px,2px | 12px,6px,6px,6px | 0.5',
      '3,1,0% | 5px,3px,3px,3px | 12px,7px,7px,7px | 0.5',
      '2,1,0% | 3px,3px,3px,3px | 7px,7px,7px,7px | 0.5',
      '0,1,auto | ,,, | 0px,0px,0px,0px | 0.5',
      '0,1,auto | ,,, | 0px,0px,0px,0px | 0', '0,1,auto | ,,, | 0px,0px,0px,0px | 0.5',
      '0,1,auto | ,,, | 0px,0px,0px,0px | 0', '0,1,auto | ,,, | 0px,0px,0px,0px | 0.25']);
  },
  async 'classes: a child has its own transform and shadow; the later rule wins, as on native'(d) {
    await d.eval("page.mount('classes', {})");
    const computed = (property, ...names) => d.eval(`page.computed(${[property, ...names].map(name => JSON.stringify(name))})`);
    assert.deepEqual(await computed('translate', 'child', 'both'), ['0px 8px', '16px 8px']);
    assert.deepEqual(await computed('scale', 'child'), ['1 3']);
    assert.ok(!(await computed('boxShadow', 'child'))[0].includes('0.1'), 'the shadow of its parent');
    const red = 'rgb(239, 68, 68)', blue = 'rgb(59, 130, 246)';
    assert.deepEqual(await computed('backgroundColor', 'group', 'state', 'late'), [blue, blue, red]);
    for (const name of ['hover', 'ordered']) {
      const [x, y, w, h] = await d.eval(`page.box('${name}')`);
      await d.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + w / 2, y: y + h / 2 });
      assert.deepEqual(await computed('backgroundColor', name), [blue], name);
      await d.size(700, H); assert.deepEqual(await computed('backgroundColor', name), [red], name + ' in a narrow window'); await d.size(W, H);
    }
    await d.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: H - 1 });
  },
  async 'an opening animation ends where the overlay belongs'(d) {
    const css = '@keyframes grow { from { opacity: 0; scale: 0.5 } } #overlay { animation: grow 200ms linear }';
    for (const [y, side] of [[280, 'bottom'], [540, 'top']]) {
      await d.eval(`page.mount('popover', ${JSON.stringify({ at: [360, y], placement: 'bottom' })}, ${JSON.stringify(css)})`);
      const frames = await d.eval('page.frames({ open: true }, 320)');
      assert.ok(frames[1].overlay[2] < frames.at(-1).overlay[2], 'it did grow');
      assert.deepEqual([...new Set(frames.map(s => s.side))], [side]);
      const s = await d.eval('page.settled()');
      near(s.overlay.slice(0, 2), placed(s.target, s.overlay.slice(2), side, 'center'), 'after the animation'); arrow(s, 'after the animation');
    }
  },
  async 'two overlays on one element: each keeps its place when the other goes and comes back'(d, css) {
    await d.eval(`page.mount('two', { at: [360, 280] })`);
    await d.eval(`page.set('open', true)`); await d.eval(`page.set('second', true)`);
    const one = [360, 324, 60, 30], two = [444, 280, 60, 30];
    let s = await d.eval('page.settled()'); near(s.overlay, one, 'the first'); near(s.second, two, 'the second');
    const names = await d.eval('page.names()'); if (css) assert.deepEqual([...new Set(names)], [names[0]]);
    await d.eval(`page.set('second', false)`); s = await d.eval('page.settled()'); near(s.overlay, one, 'the first alone'); assert.equal(s.second, undefined);
    await d.eval(`page.set('second', true)`); s = await d.eval('page.settled()'); near(s.overlay, one, 'the first again'); near(s.second, two, 'the second again');
    await d.eval('window.scrollTo(0, 50)'); s = await d.eval('page.settled()'); near(s.overlay, [360, 274, 60, 30], 'scrolled'); near(s.second, [444, 230, 60, 30], 'scrolled');
    await d.eval(`page.set('open', false); page.set('second', false)`); await sleep(50);
    assert.equal((await d.eval('page.names()'))[0] || '', '');
  },
  async 'an overlay stays in its place while it exits'(d) {
    const css = '#overlay { transition: opacity 200ms linear } #overlay[data-ending] { opacity: 0 }';
    await d.eval(`page.mount('popover', ${JSON.stringify({ at: [360, 330], placement: 'bottom', fit: true, size: [160, 2000] })}, ${JSON.stringify(css)})`);
    await d.eval(`page.set('open', true)`);
    let before = await d.eval('page.settled()'), frames = await d.eval('page.frames({ open: false }, 600)');
    assert.equal(frames.at(-1), null, 'it is removed'); assert.ok(frames.length > 5, 'after its transition');
    for (const s of frames.slice(0, -1)) near(s.overlay, before.overlay, 'while its transition runs');
    // The scope of the anchor ends first when a part has a slow cleanup.
    await d.eval(`page.mount('late', { at: [360, 280], time: 200 })`);
    await d.eval(`page.set('open', true)`);
    before = await d.eval('page.settled()'); near(before.overlay, [360, 246, 60, 30], 'before it exits');
    frames = await d.eval('page.frames({ open: false }, 600)');
    assert.equal(frames.at(-1), null, 'it is removed'); assert.ok(frames.length > 5, 'after the cleanup');
    for (const s of frames.slice(0, -1)) near(s.overlay, before.overlay, 'while the cleanup runs');
  },
  // last: turning touch emulation off does not bring back the mouse, and `hover:` needs one
  async 'a finger reaches the nearest touch target around it, the mouse only what is under it; a touch screen has larger controls'(d) {
    await d.eval("page.mount('touch', {})");
    assert.deepEqual(await d.eval('page.heights()'), [36, 20]);
    const at = async (x, y) => { await d.tap(x, y); const finger = await d.eval('page.said()'); await d.click(x, y); return [finger, await d.eval('page.said()')]; };
    assert.deepEqual(await at(99, 110), ['first', ''], 'with a mouse as the main pointer: 24');
    // Chrome itself gives a touch to what can be clicked within some 8 px of it.
    assert.deepEqual(await at(85, 110), ['', '']);
    await d.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await d.size(W, H, true);
    try {
      assert.ok(await d.eval('matchMedia("(pointer: coarse)").matches'), 'this browser does not emulate a touch screen');
      assert.deepEqual(await d.eval('page.heights()'), [44, 20]);
      for (const [x, y, name, what] of [[110, 110, 'first', 'its box'], [89, 110, 'first', 'left of it, outside its parent'], [84, 110, '', 'more than 12 away'], [110, 89, 'first', 'above'],
        [121, 110, 'first', 'between the two'], [123, 110, 'second', 'nearer to the second'], [110, 127, 'plain', 'the box of a neighbour'],
        [190, 205, 'down true up', 'a target that captures the pointer'], [200, 290, 'wide', 'above one that is wide enough'], [200, 286, '', 'more than 12 above it'],
        [402, 122, 'cut', 'what its clip path leaves'], [418, 122, '', 'what its clip path cut away'], [428, 122, 'cut', 'right of its box']]) {
        await d.tap(x, y);
        assert.equal(await d.eval('page.said()'), name, what);
      }
      assert.equal(await d.eval('document.querySelectorAll("[data-active]").length'), 0);
    } finally { await d.send('Emulation.setTouchEmulationEnabled', { enabled: false }); await d.size(W, H); }
  },
};

async function run(dir, shots) {
  const found = browser();
  if (found === undefined) { console.log('NOT RUN: no Chrome for the browser fixture (set CHROME)'); return; }
  if (shots) mkdirSync(shots, { recursive: true });
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://page').pathname, file = path === '/' ? 'index.html' : path.slice(1);
    if (file !== 'index.html' && !/^m\/\d+\.js$/.test(file) || !existsSync(join(dir, file))) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html', 'cache-control': 'no-store' }).end(readFileSync(join(dir, file)));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const profile = mkdtempSync(join(tmpdir(), 'lapis-overlays-'));
  // (headless Chrome has no mouse of its own: say it has one, or `@media (hover: hover)` is false)
  const chrome = spawn(found[0], ['--headless=new', '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  const gone = new Promise(done => chrome.once('exit', done));
  let failed = 0, passed = 0;
  try {
    const port = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 200 && !existsSync(port); i++) await sleep(50);
    const [number] = readFileSync(port, 'utf8').split('\n');
    const target = (await (await fetch(`http://127.0.0.1:${number}/json/list`)).json()).find(t => t.type === 'page');
    const d = await Devtools.open(target.webSocketDebuggerUrl);
    console.log(found[1]);
    for (const css of [true, false]) {
      await d.size(W, H);
      await d.load(`http://127.0.0.1:${server.address().port}/${css ? '' : '?fallback'}`);
      if (css) assert.ok(await d.eval('CSS.supports("anchor-name: --a")'), 'this browser has no CSS anchor positioning');
      for (const [name, test] of Object.entries(tests)) {
        const title = (css ? 'CSS anchors: ' : 'TS placement: ') + name;
        try { await test(d, css, shots); assert.deepEqual(d.errors.splice(0), []); passed++; console.log('✔ ' + title); }
        catch (error) { failed++; console.log('✖ ' + title + '\n  ' + error.message); d.errors.length = 0; await d.size(W, H); }
      }
    }
    d.socket.close();
  } finally {
    chrome.kill();
    await gone;
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`pass ${passed}\nfail ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

const out = argument('--write'), given = argument('--page'), shots = argument('--shots');
if (!isMainThread) await graph(workerData);
else if (out !== undefined) await write(out);
else {
  const dir = given ?? mkdtempSync(join(tmpdir(), 'lapis-overlays-page-'));
  try { if (given === undefined) await write(dir); await run(dir, shots); } finally { if (given === undefined) rmSync(dir, { recursive: true, force: true }); }
}
