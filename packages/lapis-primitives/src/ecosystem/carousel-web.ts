/** #carousel, Web entry: embla-carousel directly, destroyed with the attachment. A non-DOM host (the testing host) uses the native
 *  path's measurement and snapping. */
import EmblaCarousel from 'embla-carousel';
import type { EmblaCarouselType, EmblaOptionsType } from 'embla-carousel';
import { defer } from '@lapisui/core/signals';
import type { Element } from '@lapisui/core';
import { isDom } from './dom-web.js';
import type { CarouselApi, CarouselOptions } from './carousel.js';
import { startCarousel as startHosted } from './carousel-native.js';

export function emblaOptions(options: CarouselOptions): EmblaOptionsType {
  const out: EmblaOptionsType = {};
  if (options.align !== undefined) out.align = options.align;
  if (options.loop !== undefined) out.loop = options.loop;
  if (options.containScroll !== undefined) out.containScroll = options.containScroll;
  if (options.startIndex !== undefined) out.startIndex = options.startIndex;
  if (options.watchDrag !== undefined) out.watchDrag = options.watchDrag;
  return out;
}
export function wrap(embla: EmblaCarouselType): CarouselApi {
  const api: CarouselApi = {
    scrollNext: () => embla.scrollNext(), scrollPrev: () => embla.scrollPrev(), scrollTo: index => embla.scrollTo(index),
    selectedScrollSnap: () => embla.selectedScrollSnap(), scrollSnapList: () => embla.scrollSnapList(),
    canScrollNext: () => embla.canScrollNext(), canScrollPrev: () => embla.canScrollPrev(),
    on: (_event, listener) => { const fn = (): void => listener(api); embla.on('select', fn); return () => { embla.off('select', fn); }; },
  };
  return api;
}
export function startCarousel(viewport: Element, options: CarouselOptions, onApi?: (api: CarouselApi) => void): void {
  if (!isDom(viewport)) { startHosted(viewport, options, onApi); return; }
  const embla = EmblaCarousel(viewport, emblaOptions(options));
  defer(() => embla.destroy());
  onApi?.(wrap(embla));
}
