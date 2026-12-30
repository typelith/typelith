// The page overlays.mjs drives in a real browser: one overlay scene at a time, and what the browser made of it.
import 'virtual:lapisui/styles';
import { Portal, Show, View, mask, render } from '@lapisui/core';
import { motionValue } from '@lapisui/core/motion';
import { defer, signal } from '@lapisui/core/signals';
import { anchor } from '@lapisui/primitives';
import { Button, Checkbox, Input, Popover, Select, Sheet } from '@lapisui/kit';
import { App, check as follow } from '../../../lapis/test/fixtures/destructured.tsx';
import { boxes, sizes } from '../sizes.ts';
import { Classes } from './classes.tsx';

const elements = new Map();
const mark = name => element => { if (element) elements.set(name, element); };
const round = value => Math.round(value * 100) / 100;
const box = name => { const r = elements.get(name).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(round); };
/** A page taller than the window, the target at (left, top) in it. */
const page = (at, children) => View({ style: { position: 'relative', height: 3000 }, children: [
  View({ ref: mark('target'), style: { position: 'absolute', left: at[0], top: at[1], width: 80, height: 40, backgroundColor: '#dddddd' } }), ...children] });
const popover = (at, open, props, children) => View({ style: { position: 'relative', height: 3000 }, children: Popover({
  get open() { return open.value; }, onOpenChange: next => { open.value = next; },
  get children() { return [
    Popover.Trigger({ ref: mark('target'), style: { position: 'absolute', left: at[0], top: at[1], width: 80, height: 40, minWidth: 0 }, children: 'More' }),
    Popover.Content({ ref: mark('overlay'), id: 'overlay', ...props, children: [Popover.Arrow({ ref: mark('arrow'), id: 'arrow' }), ...children()] }),
  ]; },
}) });
const sized = (width, height) => () => [View({ ref: mark('body'), style: { width, height } })];

const said = [];
const check = (name, left) => Checkbox({ ref: mark(name), style: { position: 'absolute', left, top: 0 }, onCheckedChange: () => { said.push(name); } });
const styles = signal({}), fade = motionValue(0);
let app, open, second;
const scenes = {
  // `open` closes the modal, which is there from the start; `second` mounts one more button behind it.
  modal: () => { const button = (name, left) => Button({ ref: mark(name), style: { position: 'absolute', left, top: 0, width: 90, height: 40 }, onClick: () => { said.push(name); }, children: name }); return [
    button('before', 0), Show({ get when() { return !open.value; }, children: () => Portal({ modal: true, children: Button({ ref: mark('inside'), style: { position: 'absolute', left: 0, top: 200, pointerEvents: 'auto' }, children: 'inside' }) }) }),
    button('after', 100), Show({ get when() { return second.value; }, children: () => button('later', 200) })]; },
  masked: ({ pattern, value }) => Input({ ref: mark('field'), filter: [mask(pattern)], defaultValue: value, onInput: e => { said.push(e.currentTarget.value); } }),
  destructured: () => App(),
  classes: () => Classes({ mark }),
  // Style values that come and go: `styles` is the style object of the one box.
  styled: () => View({ ref: mark('body'), id: 'half', get style() { return styles.value; } }),
  select: () => View({ style: { width: 240 }, children: Select({ defaultValue: 'a', children: [
    Select.Trigger({ ref: mark('target'), children: Select.Value({}) }), Select.Content({ ref: mark('overlay'), children: Select.Item({ value: 'a', children: 'Elm' }) })] }) }),
  edge: () => View({ children: [View({ ref: mark('edge'), style: { borderWidth: 2, width: 50, height: 20 } }), View({ ref: mark('body') })] }),
  field: () => View({ children: Input({ ref: mark('field'), placeholder: 'City' }) }),
  sheet: () => View({ children: Sheet({ defaultOpen: true, children: Sheet.Portal({ children: Sheet.Popup({
    children: Button({ ref: mark('inside'), onClick: () => { said.push('inside'); }, children: 'inside' }) }) }) }) }),
  // Two checkboxes 4 apart in a box that is no larger, a button, a form that a small button sends, a box that is scrolled.
  touch: () => View({ children: [
    View({ ref: mark('row'), style: { position: 'absolute', left: 100, top: 100, width: 44, height: 20 }, children: [check('first', 0), check('second', 24)] }),
    Button({ ref: mark('plain'), style: { position: 'absolute', left: 100, top: 126, width: 44, height: 20 }, onClick: () => { said.push('plain'); }, children: 'No' }),
    Button({ ref: mark('button'), style: { position: 'absolute', left: 300, top: 100 }, children: 'Save' }),
    View({ ref: mark('dragged'), class: 'touch-target', style: { position: 'absolute', left: 200, top: 200, width: 10, height: 10 },
      onPointerDown: e => { e.currentTarget.setPointerCapture(e.pointerId); said.push('down ' + e.currentTarget.hasPointerCapture(e.pointerId)); }, onPointerUp: () => { said.push('up'); } }),
    View({ ref: mark('wide'), class: 'touch-target', style: { position: 'absolute', left: 100, top: 300, width: 200, height: 20 }, onClick: () => { said.push('wide'); } }),
    // A target of which a clip path leaves the left 4: the rest of its box is not on it, the room around the box still is.
    View({ ref: mark('cut'), class: 'touch-target', style: { position: 'absolute', left: 400, top: 100, width: 20, height: 44, clipPath: 'M0 0H4V44H0Z' }, onClick: () => { said.push('cut'); } }),
  ] }),
  sizes: () => View({ children: [boxes(mark), View({ ref: mark('own'), id: 'own', style: { width: 100, height: 50, padding: 10 } })] }),
  popover: ({ at, size = [160, 100], ...props }) => popover(at, open, props, sized(...size)),
  // Two overlays on one element, each in a scope of its own.
  two: ({ at }) => page(at, [
    Show({ get when() { return open.value; }, children: () => View({ ref: mark('overlay'), style: { width: 60, height: 30 }, use: anchor(elements.get('target'), { placement: 'bottom-start' }) }) }),
    Show({ get when() { return second.value; }, children: () => View({ ref: mark('second'), style: { width: 60, height: 30 }, use: anchor(elements.get('target'), { placement: 'right-start' }) }) }),
  ]),
  // A part of the overlay has a cleanup that takes `time`, so the node outlives the scope of its anchor.
  late: ({ at, time }) => page(at, [Show({ get when() { return open.value; }, children: () => View({ ref: mark('overlay'), style: { width: 60, height: 30 },
    use: [anchor(elements.get('target'), { placement: 'top-start' }), () => { defer(() => new Promise(done => setTimeout(done, time))); }] }) })]),
};
/** After the next frame is drawn: an animation frame comes before its layout and resize observers. */
const frame = () => new Promise(done => requestAnimationFrame(() => { const { port1, port2 } = new MessageChannel(); port1.onmessage = done; port2.postMessage(0); }));

window.page = {
  /** Mounts a scene closed; `css` is the page's own style sheet. */
  async mount(name, options, css = '') {
    if (app) { app.dispose(); await app.settle?.(); }
    elements.clear();
    document.getElementById('css').textContent = css;
    window.scrollTo(0, 0);
    open = signal(false); second = signal(false);
    // The parts of `modal` are the body's own children: a modal blocks each of those, not one box around them.
    app = render(() => scenes[name](options), name === 'modal' ? document.body : document.getElementById('root'));
    await frame();
  },
  set(which, value) { (which === 'second' ? second : open).value = value; },
  /** Frames until nothing changes any more, and what the last one shows. */
  async settled(state = true) { await new Promise(done => setTimeout(done, 160)); await frame(); await frame(); return state ? this.state() : undefined; },
  state() {
    const overlay = elements.get('overlay'), arrow = elements.get('arrow'), style = getComputedStyle(overlay);
    const out = { target: box('target'), overlay: box('overlay'), side: overlay.getAttribute('data-side'), css: overlay.style.positionArea || '', max: overlay.style.maxHeight || overlay.style.maxWidth || '' };
    if (elements.has('second') && elements.get('second').isConnected) out.second = box('second');
    if (arrow?.isConnected) {
      const a = arrow.getBoundingClientRect(), s = getComputedStyle(arrow);
      out.arrow = [round(a.x + a.width / 2), round(a.y + a.height / 2)];
      out.edges = ['Top', 'Right', 'Bottom', 'Left'].filter(edge => parseFloat(s['border' + edge + 'Width']) > 0).join(' ');
      out.line = s.borderTopColor === style.borderTopColor;
    }
    return out;
  },
  /** Opens or closes the overlay, or scrolls to the next of `scroll` before each frame; the state in every frame of the next `ms`. */
  async frames({ open: next, scroll = [] }, ms) {
    const out = [], end = performance.now() + ms;
    if (next !== undefined) open.value = next;
    while (scroll.length > 0 || performance.now() < end) {
      if (scroll.length > 0) window.scrollTo(0, scroll.shift());
      await frame();
      if (!elements.get('overlay')?.isConnected) { out.push(null); break; }
      out.push(this.state());
    }
    return out;
  },
  at(x, y) { const hit = document.elementFromPoint(x, y); return [...elements].find(([, element]) => element === hit)?.[0] ?? hit?.tagName ?? ''; },
  scroller() { let s = elements.get('body').parentElement; while (getComputedStyle(s).overflowY === 'visible') s = s.parentElement; s.scrollTop = 1e6; return [s.clientHeight, s.scrollHeight, round(s.scrollTop)]; },
  /** The colors of what is typed and of the placeholder. */
  colors() { return [null, '::placeholder'].map(part => getComputedStyle(elements.get('field'), part).color); },
  /** The boxes of sizes.ts: as they are, and as they are to be. */
  sizes() { return [sizes.map(line => { const name = line.replace(/( \d+){2}$/, ''); return [name, ...box(name).slice(2)].join(' '); }), sizes]; },
  /** The borders of a box that has only a width, and of one that has none. */
  borders() { return ['edge', 'body'].map(name => { const s = getComputedStyle(elements.get(name)); return [s.borderTopWidth, s.borderTopStyle].join(' '); }); },
  /** The widths of three boxes of 100 with 10 of padding: Lapis's own with an author's rule, and two the page made. */
  foreign() {
    document.getElementById('css').textContent = '#own { box-sizing: content-box }';
    const made = parent => { const node = document.createElement('div'); node.style.cssText = 'width:100px;padding:10px'; parent.append(node); const { width } = node.getBoundingClientRect(); node.remove(); return width; };
    return [box('own')[2], made(elements.get('own')), made(document.body)];
  },
  /** What the browser makes of a style that changes: the parts of flex, border-width and border-radius, and the opacity. */
  styled(...steps) {
    const s = getComputedStyle(elements.get('body'));
    return steps.map(step => {
      styles.value = step.opacity === 'motion' ? { ...step, opacity: fade } : step;
      return [[s.flexGrow, s.flexShrink, s.flexBasis], ['Top', 'Right', 'Bottom', 'Left'].map(side => elements.get('body').style['border' + side + 'Width']), [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius], s.opacity].join(' | ');
    });
  },
  /** The computed values of one property, by the name of the element. */
  computed(property, ...names) { return names.map(name => getComputedStyle(elements.get(name))[property]); },
  box,
  focused() { return [...elements].find(([, element]) => element === document.activeElement)?.[0] ?? ''; },
  select(from, to) { const field = elements.get('field'); said.length = 0; field.addEventListener('compositionstart', () => { said.push('compositionstart'); }); field.focus(); field.setSelectionRange(from, to); },
  /** The field after an input method, and what the app was told. */
  typed() { const { value, selectionStart: from, selectionEnd: to } = elements.get('field'); return { field: from === to ? [value, to] : [value, from, to], events: said.splice(0) }; },
  /** Runs the shared check of destructured.tsx; what differs. */
  async destructured() {
    await this.mount('destructured', {});
    const wrong = [], text = id => document.getElementById(id).textContent;
    follow(text, () => document.getElementById('price').parentElement.click(), (actual, expected) => { if (actual !== expected) wrong.push([actual, expected]); });
    return wrong;
  },
  /** What the touch or click before reached. */
  said() { return said.splice(0).join(' '); },
  heights() { return ['button', 'first'].map(name => box(name)[3]); },
  names() { return [elements.get('target').style.anchorName, elements.get('overlay')?.style.positionAnchor, elements.get('second')?.style.positionAnchor]; },
  ready: true,
};
