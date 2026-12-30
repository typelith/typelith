// Compiled by lith test and by the Web JSX transform for Node.
import { Await, Image, NavigationStack, Path, Scroll, Show, Single, Text, View, drag, type ImageLoader } from '@lapisui/core';
import { animate, derive, motionValue, springFollow, transform } from '@lapisui/core/motion';
import { computed, defer, signal, tracked } from '@lapisui/core/signals';
import { renderTest, type TestApp } from '@lapisui/core/testing';
import { Tabs } from '@lapisui/kit';

const x = motionValue(2);

function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) throw new Error(what + ': expected ' + String(expected) + ', got ' + String(actual));
}

const sizes = {
  first: { width: 60, height: 20, x: 4 }, second: { width: 70, height: 20, x: 64 },
};

function tabMarker(app: TestApp) {
  return app.findAll('view').find(n => n.element.styles.translateX !== undefined)!.element;
}

export function tabs(): void {
  const app = renderTest(() => <Tabs defaultValue="a"><Tabs.List>
    <Tabs.Trigger id="first" value="a">First</Tabs.Trigger>
    <Tabs.Trigger id="second" value="b">Second</Tabs.Trigger>
  </Tabs.List></Tabs>, { sizes });
  try {
    const marker = tabMarker(app);
    equal(marker.styles.translateX, 4, 'first marker position');
    app.find('view', { id: 'second' }).click();
    equal(marker.styles.translateX, 64, 'spring reaches second tab immediately');
    equal(marker.styles.width, 70, 'second marker width');
  } finally { app.dispose(); }
}

export function stackTabs(): void {
  for (const delayed of [false, true]) {
    const pages = tracked.Array(['home']), show = signal(false), selected = signal('b');
    const app = renderTest(() => <NavigationStack entries={pages} scene={Single}>{page => {
      if (page !== 'tabs') return <View />;
      const tabs = <Tabs value={selected.value}><Tabs.List>
        <Tabs.Trigger id="first" value="a">First</Tabs.Trigger>
        <Tabs.Trigger id="second" value="b">Second</Tabs.Trigger>
      </Tabs.List></Tabs>;
      return delayed ? <Show when={show.value}>{tabs}</Show> : tabs;
    }}</NavigationStack>, { sizes });
    try {
      pages.push('tabs');
      if (delayed) {
        equal(app.findAll('view', { id: 'second' }).length, 0, 'tabs hidden before Show');
        show.value = true;
      }
      app.flushResize();
      const marker = tabMarker(app);
      equal(marker.styles.translateX, 64, 'selected tab on push');
      equal(marker.styles.width, 70, 'selected width on push');

      pages.push('cover');
      selected.value = 'a';
      app.flushResize();
      equal(marker.styles.translateX, 64, 'measurement deferred while detached');
      pages.pop();
      app.flushResize();
      equal(tabMarker(app), marker, 'retained marker');
      equal(marker.styles.translateX, 4, 'selection changed while detached');
      equal(marker.styles.width, 60, 'selected width on return');
    } finally { app.dispose(); }
  }
}

export async function motion(): Promise<void> {
  for (const mode of ['instant', 'clock'] as const) {
    let pending: Promise<boolean> | undefined;
    const app = renderTest(() => {
      const progress = transform(x, [0, 10], [0, 1]);
      const angle = derive([x], v => v * 2);
      const y = motionValue(0);
      const follow = springFollow(y);
      return [
        <View id="box" style={{ translateX: x, translateY: follow, opacity: progress, rotate: angle }} use={drag({ x, momentum: false })} />,
        <View id="fade" use={animate({ initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: .1, ease: 'linear' } })} />,
        <Path d="M0 0H10" strokeEnd={progress} />,
        <Scroll scrollY={y} />,
      ];
    }, { motion: mode });
    try {
      const box = app.find('view', { id: 'box' }), styles = box.element.styles;
      const fade = app.find('view', { id: 'fade' }).element.styles;
      x.set(2);
      equal(styles.translateX, 2, 'module value');
      const done = x.animateTo(10, { duration: .1, ease: 'linear' });
      if (mode === 'clock') {
        app.advance(50);
        equal(styles.translateX, 6, 'halfway');
        equal(fade.opacity, .5, 'attachment halfway');
        app.advance(50);
      }
      equal(styles.translateX, 10, 'target');
      equal(fade.opacity, 1, 'attachment target');
      equal(styles.rotate, 20, 'derived angle');
      equal(styles.opacity, 1, 'derived style');
      equal(app.find('path').element.attributes.get('strokeEnd'), '1', 'derived trim');
      equal(await done, true, 'finished');
      app.find('scroll').scroll(40);
      if (mode === 'clock') app.advance(2000);
      equal(styles.translateY, 40, 'spring follows scroll');
      box.pointer('pointerdown', 0, 0);
      box.pointer('pointermove', 20, 0);
      box.pointer('pointerup', 20, 0);
      equal(x.get(), 30, 'drag');
      equal(styles.translateX, 30, 'drag style');
      if (mode === 'clock') {
        const interrupted = x.animateTo(0);
        x.stop();
        equal(await interrupted, false, 'stopped');
        pending = x.animateTo(0);
      }
    } finally { app.dispose(); }
    if (pending) equal(await pending, false, 'clock disposed');
    equal(x.get(), 30, 'last frame survives disposal');
  }
}

export async function image(): Promise<void> {
  const blob = new Blob(['image']);
  let cleaned = false;
  const app = renderTest(() => <Await of={Promise.resolve(blob)}>{src => {
    equal(src.value, blob, 'ready source');
    defer(() => { equal(src.value, blob, 'source at cleanup'); cleaned = true; });
    return <Image src={src.value} />;
  }}</Await>);
  try {
    await app.settle();
    equal(app.findAll('image').length, 1, 'mounted image');
  } finally { await app[Symbol.asyncDispose](); }
  equal(cleaned, true, 'disposed image');
}

export async function imageLoader(): Promise<void> {
  let calls = 0;
  const thumb: ImageLoader = { key: 'thumb', async load() { calls++; return new Blob(['thumb']); } };
  const app = renderTest(() => <Image src={thumb} />);
  try {
    await app.settle();
    equal(calls, 1, 'loader called');
    equal(app.find('image').element.attributes.get('src'), 'blob:lapis/load/thumb', 'loaded src');
  } finally { await app[Symbol.asyncDispose](); }
}

export async function resource(): Promise<void> {
  let runs = 0;
  const app = renderTest(() => {
    const loaded = computed.async(() => Promise.resolve('loaded ' + ++runs));
    const refused = computed.async(() => Promise.reject<string>(new Error('refused')));
    return [
      <Await of={loaded}>{value => <Text>{value.value}</Text>}</Await>,
      <Await of={refused} catch={error => <Text>{(error as Error).message}</Text>}>{() => <View />}</Await>,
    ];
  });
  try {
    await app.settle();
    equal(app.queryByText('loaded 1') !== null, true, 'the result of computed.async');
    equal(app.queryByText('refused') !== null, true, 'the error of computed.async');
  } finally { await app[Symbol.asyncDispose](); }
}

/** A source made inside the tag: `of` is read again only when what it reads changes, not when the request goes on. */
export async function inlineSource(): Promise<void> {
  const wait = () => new Promise<void>(done => setTimeout(done, 5));
  const id = signal('a');
  let made = 0, asked = 0;
  // Past the first few it stays pending, so that a loop fails here and does not hang the run.
  const load = async (): Promise<string> => {
    if (++asked > 9) await new Promise<void>(() => {});
    return 'loaded ' + id.peek();
  };
  const source = (key: string) => { made++; return computed.async(async () => (await load()) + key); };
  const plain = signal(0);
  let promises = 0;
  const promise = async (n: number): Promise<string> => { promises++; return 'plain ' + String(n); };
  const app = renderTest(() => [
    <Await of={source(id.value)}>{value => <Text>{value.value}</Text>}</Await>,
    <Await of={promise(plain.value)}>{value => <Text>{value.value}</Text>}</Await>,
  ]);
  try {
    await wait();
    equal(made + ' ' + asked + ' ' + promises, '1 1 1', 'sources made at first');
    equal(app.queryByText('loaded aa') !== null, true, 'the first result');
    equal(app.queryByText('plain 0') !== null, true, 'the first promise');
    id.value = 'b';
    plain.value = 1;
    await wait();
    equal(made + ' ' + asked + ' ' + promises, '2 2 2', 'sources made after a change');
    equal(app.queryByText('loaded bb') !== null, true, 'the second result');
    equal(app.queryByText('plain 1') !== null, true, 'the second promise');
    await app.settle();
  } finally { await app[Symbol.asyncDispose](); }
}
