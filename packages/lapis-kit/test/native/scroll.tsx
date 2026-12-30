// The scrollbar of a ScrollArea as the native engine moves it: under the pointer, over rows of any height, and gone when not wanted.
import { effect, signal } from '@lapisui/core/signals';
import { argv } from 'lith:process';
import { For, ref, Text, Theme, View, type ScrollElement } from '@lapisui/core';
import { derive, motionValue } from '@lapisui/core/motion';
import { currentRoot } from '../../../lapis/src/window/window.js';
import * as U from '@lapisui/kit';
import { elementOf, firstChildOf, getAttribute, nextSiblingOf, nodeH, renderNativeTest } from '../../../lapis/src/host/testing/probe.js';
import { nativeNode } from '../../../lapis/src/native.js';

const width = 300, height = 200, right = width - 4;
/** An area over the whole window. `renders`: how often its content was built or changed. */
function open(heights: readonly number[], reduced = false, derived = false) {
  const rows = signal<readonly number[]>(heights), offset = motionValue(0), size = signal(height);
  const area = ref<ScrollElement>();
  let renders = 0, pressed = 0;
  const app = renderNativeTest(() => {
    if (reduced) { const { data } = currentRoot().window; data.value = { ...data.peek(), reducedMotion: true }; }
    const scroll = derived ? derive([offset], y => y) : offset;
    return <U.ScrollArea ref={area} scrollY={scroll} style={{ width, height: size.value }}>
    <View onPointerDown={() => { pressed++; }}>
      <For each={rows.value}>{h => { renders++; effect(() => { void h; }); return <View style={{ height: h }}><Text>row</Text></View>; }}</For>
    </View>
  </U.ScrollArea>;
  }, { width, height });
  const settle = (ms = 64): void => { app.advance(ms); };
  settle();
  /** The scrollbar is what comes after the content in the column. */
  const bar = (): number => { const content = firstChildOf(firstChildOf(nativeNode(area.value!))); return nextSiblingOf(content); };
  const thumb = (): { top: number; height: number; opacity: number } | null => {
    const at = bar();
    if (at === 0 || nodeH(at) === 0) return null;
    const node = firstChildOf(at), seen = app.presented(elementOf(node)), whole = app.presented(elementOf(at));
    return { top: Math.round(seen!.y), height: Math.round(nodeH(node)), opacity: Math.round(whole!.opacity * 100) / 100 };
  };
  return { app, area, rows, offset, size, settle, thumb, bar, renders: () => renders, pressed: () => pressed, max: () => rows.peek().reduce((a, b) => a + b, 0) - size.peek() };
}
const say = (name: string, ...rest: unknown[]): void => { console.log(name + ':', ...rest.map(r => typeof r === 'object' ? JSON.stringify(r) : String(r))); };
const even = Array.from({ length: 50 }, () => 40), mixed = Array.from({ length: 60 }, (_, i) => 20 + i * 37 % 160);

{
  const t = open([40, 40]);
  say('fits', t.bar() === 0 ? 'no scrollbar' : 'a scrollbar');
  t.rows.value = even; t.settle();
  say('grew', t.thumb()?.height, 'hidden', t.thumb()?.opacity);
  const said = (name: string): string | null => getAttribute(t.bar(), name);
  say('said', said('role'), said('aria-orientation'), said('aria-valuemin'), said('aria-valuenow'), said('aria-valuemax'), said('aria-controls') === getAttribute(nativeNode(t.area.value!), 'id') && said('aria-controls') !== null ? 'of the area' : 'of nothing');
  t.rows.value = [40]; t.settle();
  say('shrank', t.bar() === 0 ? 'no scrollbar' : 'a scrollbar');
  t.app.stop();
}
for (const [name, heights] of [['even', even], ['mixed', mixed]] as const) {
  const t = open(heights), before = t.renders();
  t.app.move(right, 5); t.settle(300);
  say(name + ', hovered', t.thumb()?.opacity);
  t.app.pointerDown(right, 5);
  let last = 0, back = 0, off = 0, most = 0;
  for (let y = 5; y <= height + 20; y += 3) {
    t.app.move(right, y); t.settle(16);
    const at = t.offset.peek(), top = t.thumb()!.top;
    if (at < last) back++;
    last = at;
    most = Math.max(most, Math.abs(top - Math.min(height - t.thumb()!.height, y - 5)));
    off = Math.max(off, at);
  }
  say(name + ', to the end', Math.round(off) === t.max() ? 'at the end' : off + ' of ' + t.max(), 'back ' + back, 'from the pointer ' + most);
  for (let y = height; y >= -20; y -= 3) { t.app.move(right, y); t.settle(16); }
  say(name + ', to the start', Math.round(t.offset.peek()));
  t.app.pointerUp(right, 0); t.settle();
  say(name + ', rendered again', t.renders() - before, 'text pressed', t.pressed());
  t.app.stop();
}
{
  // The rows get other heights while the thumb is held, as those of a list do when they are measured.
  const t = open(even.slice(0, 10));
  t.app.move(right, 5); t.app.pointerDown(right, 5);
  let last = 0, back = 0;
  const lengths = new Set<number>();
  for (let y = 5, i = 0; y <= 100; y += 5, i++) {
    t.app.move(right, y); t.settle(16);
    if (t.offset.peek() < last) back++;
    last = t.offset.peek();
    lengths.add(t.thumb()!.height);
    if (i % 4 === 1) { t.rows.value = [...t.rows.peek(), ...even.slice(0, 20)]; t.settle(32); }
  }
  say('grows in a drag', 'back ' + back, 'lengths ' + lengths.size, 'thumb ' + t.thumb()!.top);
  t.app.move(right, 250); t.settle(32);
  say('grows in a drag, to the end', Math.round(t.offset.peek()) === t.max() ? 'at the end' : t.offset.peek() + ' of ' + t.max());
  t.app.pointerUp(right, 250); t.settle();
  say('let go', t.thumb()!.height < [...lengths][0]! ? 'a shorter thumb' : 'the same thumb', 'bottom ' + (t.thumb()!.top + t.thumb()!.height));
  t.app.stop();
}
{
  const t = open(even);
  t.app.move(right, 150); t.app.pointerDown(right, 150); t.app.pointerUp(right, 150); t.settle(500);
  say('a page down', Math.round(t.offset.peek()));
  t.app.pointerDown(right, 195); t.app.pointerUp(right, 195); t.settle(500);
  say('another', Math.round(t.offset.peek()));
  t.app.pointerDown(right, 5); t.app.pointerUp(right, 5); t.settle(500);
  say('a page up', Math.round(t.offset.peek()));
  t.app.stop();
}
{
  const t = open(even);
  t.app.setViewport(width, 400); t.size.value = 400; t.settle();
  say('a higher window', t.thumb()!.height);
  t.size.value = 100; t.settle();
  say('a lower one', t.thumb()!.height);
  t.app.stop();
}
{
  const t = open(even);
  t.app.touch(1, right, 100); t.settle(16);
  for (let y = 100; y >= 40; y -= 10) { t.app.touch(2, right, y); t.settle(16); }
  const moved = t.offset.peek();
  t.app.touch(3, right, 40); t.settle(200);
  say('a finger on the edge', moved > 0 && moved < 100 ? 'scrolls the content' : 'moves by ' + moved, 'thumb', t.thumb()!.opacity > 0.9 ? 'shows' : 'hidden');
  t.app.stop();
}
{
  // The program's own scrolling shows it as well, and rendering is not part of it.
  const t = open(mixed), before = t.renders();
  for (let i = 1; i <= 60; i++) { t.offset.set(i * 10); t.settle(16); }
  say('60 frames of scrolling', 'rendered ' + (t.renders() - before), 'opacity ' + t.thumb()!.opacity, 'thumb ' + (t.thumb()!.top > 0 ? 'moved' : 'stood'));
  await t.app.waitIoAsync(1000); t.settle(400);
  say('a second later', t.thumb()!.opacity);
  t.app.stop();
}
for (const reduced of [false, true]) {
  const t = open(even, reduced);
  t.app.move(right, 100); t.settle(32);
  const came = t.thumb()!.opacity;
  t.app.move(20, 100); await t.app.waitIoAsync(900); t.settle(32);
  say(reduced ? 'with less motion' : 'with motion', came === 1 ? 'there at once' : 'fades in', t.thumb()!.opacity === 0 ? 'gone at once' : 'fades out');
  t.app.stop();
}
{
  // Thin until the pointer is on it, and over the text: the text is as wide as without it.
  const t = open(even), wide = (node: number): number => Math.round(t.app.presented(elementOf(node))!.w);
  const thumb = (): number => firstChildOf(t.bar());
  t.offset.set(200); t.settle();
  const thin = wide(thumb());
  t.app.move(right, 100); t.settle(300);
  say('thickness', thin, 'under the pointer', wide(thumb()), 'text', wide(firstChildOf(firstChildOf(nativeNode(t.area.value!)))));
  t.app.stop();
}
{
  const offset = motionValue(0), fit = ref<ScrollElement>(), short = ref<ScrollElement>(), long = ref<ScrollElement>();
  const app = renderNativeTest(() => <View style={{ width, height, display: 'flex', flexDirection: 'row' }}>
    <U.ScrollArea ref={fit} scrollY={offset} style={{ width: 100, height }}><View style={{ height: 40 }} /></U.ScrollArea>
    <U.ScrollArea ref={short} scrollY={offset} style={{ width: 100, height }}><View style={{ height: 400 }} /></U.ScrollArea>
    <U.ScrollArea ref={long} scrollY={offset} style={{ width: 100, height }}><View style={{ height: 1000 }} /></U.ScrollArea>
  </View>, { width, height });
  app.advance(64);
  offset.set(600); app.advance(64);
  const bar = (area: ScrollElement): number => nextSiblingOf(firstChildOf(firstChildOf(nativeNode(area))));
  const small = bar(short.value!), large = bar(long.value!);
  const y = (node: number): number => Math.round(app.presented(elementOf(node))!.y);
  say('shared', bar(fit.value!) === 0, getAttribute(small, 'aria-valuemax'), getAttribute(large, 'aria-valuemax'),
    y(small), y(firstChildOf(small)), y(firstChildOf(large)));
  app.stop();
}
{
  const outer = ref<ScrollElement>(), inner = ref<ScrollElement>();
  const app = renderNativeTest(() => <U.ScrollArea ref={outer} style={{ width, height }}>
    <View style={{ height: 600 }}>
      <U.ScrollArea horizontal ref={inner} style={{ width, height: 40 }}><View style={{ width: 600, height: 40 }} /></U.ScrollArea>
    </View>
  </U.ScrollArea>, { width, height });
  app.advance(64);
  const bar = nextSiblingOf(firstChildOf(firstChildOf(nativeNode(outer.value!))));
  say('nested', getAttribute(bar, 'role'), nextSiblingOf(firstChildOf(nativeNode(inner.value!))) === 0);
  app.stop();
}
for (const derived of [false, true]) {
  const t = open(even, false, derived);
  if (!derived) { t.size.value = 20; t.settle(); }
  t.app.move(right, 5); t.app.pointerDown(right, 5);
  t.app.move(right, 2); t.settle();
  t.app.pointerUp(right, 2); t.settle();
  say(derived ? 'read only' : 'no travel', t.thumb()?.height, t.offset.peek());
  t.app.stop();
}
if (argv[2] === 'pictures') {
  // Not part of the test: what it looks like, to be looked at.
  for (const scheme of ['light', 'dark'] as const) {
    Theme.setColorScheme(scheme);
    const app = renderNativeTest(() => <View class="w-full h-full bg-bg text-fg p-4"><U.ScrollArea style={{ width: 328, height: 208 }} class="border border-border p-3">
      <For each={Array.from({ length: 24 }, (_, i) => i + 1)}>{i => <Text class="text-sm leading-6">{'Line ' + i + ': the bar lies over the text and takes no width from it.'}</Text>}</For>
    </U.ScrollArea></View>, { width: 360, height: 240 });
    app.frame(); app.move(200, 120); app.wheel(0, 90); app.advance(400);
    app.capture('scrolled-' + scheme + '.png'); app.frame();
    app.move(340, 60); app.advance(400);
    app.capture('hovered-' + scheme + '.png'); app.frame();
    app.dispose();
  }
}
