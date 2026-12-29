import { View, Text, Image, RecycleList, ref, type ImageLoader, type ImageSource } from '../../src/index.js';
import { Button } from '@lapisui/primitives';
import { batch, signal } from '../../src/signals/index.js';
import { renderNative, nativeNode } from '../../src/native.js';
import type { ButtonElement, MouseEvent, ImageElement, Event, VirtualListElement } from '../../src/dom/dom-types.js';
import { deflateSync } from 'lith:compress';
import stored from '../fixtures/stored.png';
import * as Host from '../../src/host/testing/probe.js';
import { disposeNativeSession, getNativeSession } from '../../src/host/native/native.js';
import { slotOf } from '../../src/host/protocol/segments.js';
import { buttonBit } from '../../src/host/native/app.js';
import { runCases } from './native-cases.js';

function equal<T>(actual: T, expected: T): void {
  if (actual !== expected) throw new Error('expected ' + String(expected) + ', got ' + String(actual));
}

function reactiveEvents(): void {
  const root = Host.createElement(1), width = signal(40), label = signal('before'), box = ref<ButtonElement>();
  const clicked: MouseEvent[] = [];
  const app = renderNative(() => View({style: {display: 'flex', flexDirection: 'column'}, children: [
    Button({ref: box, style: {get width() { return width.value; }, height: 20},
      onClick: e => { equal(e.currentTarget, box.value!); clicked.push(e); label.value = 'after'; }, children: Text({children: 'button'})}),
  ]}), root);
  Host.layout(root, 300, 200);
  const node = nativeNode(box.value!);
  const element = getNativeSession().elementsBySlot[slotOf(node)];
  if (!element) throw new Error('missing button element');
  const gestures: string[] = [];
  const record = (event: Event): void => { gestures.push(event.type); };
  for (const kind of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
    element.addEventListener(kind, record);
    element.host.emitGesture(node, kind, { scale: 2, rotation: 0, clientX: 1, clientY: 2, canceled: false });
    element.removeEventListener(kind, record);
  }
  equal(gestures.join(), 'gesturestart,gesturechange,gestureend');
  equal(Host.nodeW(node), 40); equal(Host.nodeH(node), 20);
  equal(box.value!.getBoundingClientRect().width, 40);
  width.value = 90; Host.layout(root, 300, 200); equal(Host.nodeW(node), 90);
  Host.dispatch(node, 0);
  equal(clicked[0]!.target, box.value!); equal(clicked[0]!.currentTarget, null); equal(label.value, 'after');
  app.dispose(); equal(box.value, undefined); equal(Host.isValid(node), false); Host.remove(root);
  disposeNativeSession();
}
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const thumb = 'data:image/png;base64,' + pixel;

function imageEvents(): void {
  const root = Host.createElement(1);
  const source = signal(thumb);
  const image = ref<ImageElement>(), seen: Event[] = [];
  const app = renderNative(() => View({style: {display: 'flex', flexDirection: 'row', alignItems: 'start'},
    children: Image({ref: image, get src() { return source.value; },
      onLoad: event => { equal(event.currentTarget, image.value!); seen.push(event); }, onError: event => { equal(event.currentTarget, image.value!); seen.push(event); }})}), root);
  const turn = getNativeSession().processImages;
  if (!turn) throw new Error('Image loader was not registered');
  turn(); equal(seen.length, 1); equal(seen[0]!.type, 'load'); equal(seen[0]!.currentTarget, null);
  Host.layout(root, 20, 20); equal(Host.nodeW(nativeNode(image.value!)), 1); equal(Host.nodeH(nativeNode(image.value!)), 1);
  source.value = 'data:image/png;base64,broken'; turn();
  equal(seen[seen.length - 1]!.type, 'error'); equal(seen[seen.length - 1]!.currentTarget, null);
  app.dispose(); Host.remove(root); disposeNativeSession();
}
async function loaderEvents(): Promise<void> {
  const blob = new Blob([Uint8Array.from(atob(pixel), c => c.charCodeAt(0))], { type: 'image/png' });
  const calls: string[] = [], events: string[] = [];
  let offline = true;
  function source(key: string): ImageLoader {
    return { key, async load(signal: AbortSignal): Promise<Blob> {
      calls.push(key);
      if (key === 'cancel') return new Promise<Blob>((_, reject) => {
        signal.addEventListener('abort', () => { calls.push('abort'); reject(signal.reason); });
      });
      if (offline) throw new Error('offline');
      return blob;
    } };
  }
  const a = signal<ImageLoader | undefined>(source('fly')), b = signal<ImageLoader | undefined>(undefined);
  const first = ref<ImageElement>();
  const app = Host.renderNativeTest(() => View({ children: [
    Image({ ref: first, get src() { return a.value; }, onLoad: () => events.push('a'), onError: () => events.push('error') }),
    Image({ get src() { return b.value; }, onLoad: () => events.push('b'), onError: () => events.push('error') }),
  ] }), { width: 100, height: 50 });
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await app.frameAsync(); };
  try {
    const node = nativeNode(first.value!);
    app.frame();
    equal(calls.length, 0);
    a.value = source('cancel');
    app.frame(); app.frame();
    equal(calls.join(), 'cancel');
    a.value = source('photo'); b.value = source('photo');
    await settle();
    equal(calls.join(), 'cancel,abort,photo');
    equal(events.join(), 'error,error');
    equal(Host.imageState(node), 'error');
    offline = false;
    a.value = source('photo'); b.value = source('photo');
    await settle();
    equal(calls.join(), 'cancel,abort,photo,photo');
    equal(events.join(), 'error,error,a,b');
    equal(Host.imageState(node), 'loaded');
    a.value = undefined; b.value = undefined;
    app.frame(); app.frame();
    a.value = source('photo');
    await settle();
    equal(calls.length, 4);
    equal(Host.imageState(node), 'loaded');
    equal(events.join(), 'error,error,a,b,a');
  } finally { app.stop(); }
}

// One-bit grayscale with a filter byte per row. The native decoder supplies absent PNG CRCs.
function grayPng(width: number, height: number): Uint8Array {
  const data = deflateSync(new Uint8Array(height * (1 + Math.ceil(width / 8))));
  const png = new Uint8Array(57 + data.length), view = new DataView(png.buffer);
  png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  view.setUint32(16, width); view.setUint32(20, height); png[24] = 1;
  view.setUint32(33, data.length);
  png.set([73, 68, 65, 84], 37); png.set(data, 41);
  png.set([73, 69, 78, 68], 49 + data.length);
  return png;
}

function original(): ImageLoader {
  return { key: 'original', async load(_signal: AbortSignal): Promise<Blob> { return new Blob([grayPng(2, 1)]); } };
}

async function replaceImage(): Promise<void> {
  const src = signal<ImageSource>(thumb), image = ref<ImageElement>();
  const app = Host.renderNativeTest(() => View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'start' },
    children: Image({ ref: image, get src() { return src.value; } }) }), { width: 20, height: 20 });
  try {
    const node = nativeNode(image.value!);
    app.frame();
    equal(Host.nodeW(node), 1);
    src.value = original();
    app.frame();
    equal(Host.imageState(node), 'loading');
    equal(Host.nodeW(node), 1); equal(Host.nodeH(node), 1);
    for (let i = 0; i < 6; i++) await app.frameAsync();
    equal(Host.imageState(node), 'loaded'); equal(Host.nodeW(node), 2);
    src.value = { key: 'offline', async load(_signal: AbortSignal): Promise<Blob> { throw new Error('offline'); } };
    app.frame(); equal(Host.nodeW(node), 2);
    for (let i = 0; i < 6; i++) await app.frameAsync();
    equal(Host.imageState(node), 'error'); equal(Host.nodeW(node), 0);
  } finally { app.stop(); }
}

function imageVariant(): void {
  const root = Host.createElement(1), image = ref<ImageElement>();
  const app = renderNative(() => View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'start' },
    children: Image({ ref: image, src: stored }) }), root);
  const session = getNativeSession(), turn = session.processImages!, host = session.compositor;
  try {
    const node = nativeNode(image.value!);
    Host.setDarkMode(false); turn();
    equal(Host.imageState(node), 'loaded');
    const light = session.images!.shown.get(stored)!, old = session.imageCache.get(light)!;
    // Step mode finishes any job it can start. Occupy the workers until the next turn.
    const jobs: string[] = [];
    for (let i = 0; i < 4; i++) {
      const key = 'blob:busy/' + i;
      if (host.pollImage(key, key) !== -2) break;
      equal(host.submitBlobImage(key, new Uint8Array(1)), -1);
      jobs.push(key);
    }
    Host.setDarkMode(true); turn();
    equal(session.images!.shown.get(stored) !== light, true);
    equal(Host.imageState(node), 'loading'); equal(host.imageValid(old), true);
    Host.layout(root, 20, 20); equal(Host.nodeW(node), 2);
    for (const key of jobs) equal(host.pollImage(key, key), 0);
    turn();
    equal(Host.imageState(node), 'loaded'); equal(host.imageValid(old), false);
  } finally { app.dispose(); Host.remove(root); disposeNativeSession(); }
}

async function recycleImage(): Promise<void> {
  const list = ref<VirtualListElement>(), image = ref<ImageElement>();
  const app = Host.renderNativeTest(() => RecycleList<number>({
    each: [0, 1], size: 20, ref: list, style: { width: 20, height: 20 },
    children: item => Image({ ref: image, get src() { return item.value === 0 ? thumb : original(); } }),
  }), { width: 20, height: 20 });
  try {
    app.frame(); app.frame();
    const node = nativeNode(image.value!), session = getNativeSession(), old = session.imageCache.get(thumb)!;
    equal(session.compositor.imageValid(old), true);
    batch(() => {
      list.value!.scrollToIndex(1);
      equal(Host.imageState(node), 'none');
      equal(session.compositor.imageValid(old), false);
    });
    equal(nativeNode(image.value!), node);
    app.frame(); equal(Host.imageState(node), 'loading');
    for (let i = 0; i < 6; i++) await app.frameAsync();
    equal(Host.imageState(node), 'loaded');
  } finally { app.stop(); }
}

function imageQuota(): void {
  // No renderer or Blob cache holds a second reference to these 16 Mi pixels.
  const src = signal('data:image/png;base64,' + grayPng(4096, 4096).toBase64()), image = ref<ImageElement>();
  const root = Host.createElement(1);
  const app = renderNative(() => Image({ ref: image, get src() { return src.value; } }), root);
  const session = getNativeSession(), turn = session.processImages!;
  try {
    const node = nativeNode(image.value!);
    turn();
    const old = session.imageCache.get(src.value)!;
    equal(session.compositor.imageWidth(old), 4096);
    src.value = stored;
    equal(session.compositor.imageValid(old), true);
    turn();
    equal(Host.imageState(node), 'loading'); equal(session.compositor.imageValid(old), false);
    turn(); equal(Host.imageState(node), 'loaded');
  } finally { app.dispose(); Host.remove(root); disposeNativeSession(); }
}

// N7: a listener that removes itself during dispatch must not make the next one skip.
function selfRemovingListener(): void {
  const root = Host.createElement(1), box = ref<ButtonElement>(), seen: string[] = [];
  const app = renderNative(() => Button({ref: box, style: {width: 20, height: 20}, children: Text({children: 'b'})}), root);
  const element = box.value!;
  const a = (): void => { seen.push('A'); element.removeEventListener('click', a); };
  element.addEventListener('click', a);
  element.addEventListener('click', () => seen.push('B'));
  element.addEventListener('click', () => seen.push('C'));
  Host.dispatch(nativeNode(element), 0);
  equal(seen.join(), 'A,B,C');
  Host.dispatch(nativeNode(element), 0);
  equal(seen.join(), 'A,B,C,B,C');
  app.dispose(); Host.remove(root); disposeNativeSession();
}
// N8: the W3C buttons bit of every button, never 0 (a 0 bit made the side buttons' PointerUp vanish).
function buttonBits(): void {
  equal([0, 1, 2, 3, 4].map(buttonBit).join(), '1,4,2,8,16');
  equal(buttonBit(7), 128);
}
// Its own program, not part of native-suite.ts: the Image case is about what importing Image alone registers.
await runCases({
  'Rust layout receives reactive properties and DOM-shaped refs/events from the shared UI': reactiveEvents,
  'native Image automatically registers the existing Rust loader and emits load/error': imageEvents,
  'native ImageLoader cancels, shares, retries and decodes cached bytes': loaderEvents,
  'native Image keeps thumbnail size until replacement and clears on failure': replaceImage,
  'native Image keeps its light variant while the dark request waits for a worker': imageVariant,
  'native RecycleList drops the old image even when reuse shares a batch': recycleImage,
  'native Image releases its own full quota only when decoded replacement waits': imageQuota,
  'a listener that removes itself during dispatch does not make the next one skip': selfRemovingListener,
  'the buttons bit of every pointer button is the W3C one, never 0': buttonBits,
});
