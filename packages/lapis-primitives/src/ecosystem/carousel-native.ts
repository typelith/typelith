/** #carousel, native entry (`lith` condition): slides measured through the host, compositor drag with snapping (drag.ts). */
import { defer, effect, signal, untracked } from '@lapisui/core/signals';
import { ResizeObserver, type Element, drag } from '@lapisui/core';
import { elementChildren, translateX, motionValue } from '@lapisui/core/bridge';
import type { CarouselApi, CarouselOptions } from './carousel.js';
import { snapOffsets } from './carousel-snaps.js';

export function startCarousel(viewport: Element, options: CarouselOptions, onApi?: (api: CarouselApi) => void): void {
  const container = elementChildren(viewport)[0];
  if (container === undefined) throw new Error('carousel: the viewport needs the slide container as its first child');
  const measure = (): number[] => {
    const left = container.getBoundingClientRect().left;
    const slides = elementChildren(container).map(n => { const r = n.getBoundingClientRect(); return { start: r.left - left, size: r.width }; });
    return snapOffsets(slides, viewport.getBoundingClientRect().width, options);
  };
  let snaps = measure();
  const changed = signal(0), listeners = new Set<(api: CarouselApi) => void>();
  let selected = Math.max(0, Math.min(snaps.length - 1, options.startIndex ?? 0));
  const x = motionValue(snaps[selected]!);
  defer(translateX(container, x));
  /** The sizes or the slides may have changed (a resized window, slides that arrived). */
  const remeasure = (): void => {
    const next = measure();
    if (next.length === snaps.length && next.every((v, i) => v === snaps[i])) return;
    snaps = next;
    const index = Math.min(selected, snaps.length - 1);
    x.jump(snaps[index]!);
    changed.value = changed.peek() + 1;
    select(index);
  };
  const nearest = (value: number): number => { let best = 0; for (let i = 1; i < snaps.length; i++) if (Math.abs(snaps[i]! - value) < Math.abs(snaps[best]! - value)) best = i; return best; };
  const select = (index: number): void => { if (index !== selected) { selected = index; for (const l of listeners) l(api); } };
  const go = (index: number): void => {
    remeasure();
    const count = snaps.length, next = options.loop ? (index % count + count) % count : Math.max(0, Math.min(count - 1, index));
    void x.animateTo(snaps[next]!); select(next);
  };
  const api: CarouselApi = {
    scrollNext: () => go(selected + 1), scrollPrev: () => go(selected - 1), scrollTo: go,
    selectedScrollSnap: () => selected, scrollSnapList: () => snaps.map(v => snaps.length < 2 ? 0 : (v - snaps[0]!) / (snaps[snaps.length - 1]! - snaps[0]!)),
    canScrollNext: () => !!options.loop || selected < snaps.length - 1, canScrollPrev: () => !!options.loop || selected > 0,
    on: (_event, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  if (options.watchDrag !== false) {
    // bound anew when the snaps change: the compositor takes a copy of them
    effect(() => {
      void changed.value;
      untracked(() => {
        const low = Math.min(...snaps), high = Math.max(...snaps);
        // with loop nothing stops the drag: let go a quarter of the viewport past an end, it goes round to the other one
        const release = (state: { readonly dx: number }): void => {
          // where the hand let go (the momentum that follows already heads for a snap)
          const past = options.loop ? viewport.getBoundingClientRect().width / 4 : Infinity, at = snaps[selected]! + state.dx;
          if (at > high + past) go(snaps.length - 1);
          else if (at < low - past) go(0);
          else select(nearest(x.peek()));
        };
        drag({ x, axis: 'x', snapTo: snaps, ...options.loop ? {} : { constraints: { left: low, right: high } }, momentum: true, onEnd: release })(container);
      });
    });
  }
  const observer = new ResizeObserver(() => remeasure());
  observer.observe(viewport); observer.observe(container);
  for (const slide of elementChildren(container)) observer.observe(slide);
  defer(() => observer.disconnect());
  onApi?.(api);
}
