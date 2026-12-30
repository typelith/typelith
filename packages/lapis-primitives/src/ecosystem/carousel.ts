/**
 * carousel(): the first-order embla-carousel interface as an attachment for the viewport, whose first child is the
 * container of the slides. The Web entry (`#carousel` default) runs embla-carousel directly and destroys it with the attachment. The
 * native entry measures the slides and binds a compositor-thread horizontal drag with snapping (drag.ts), with no DOM dependency.
 * `containScroll` takes false, "trimSnaps" or "keepSnaps"; the `true` of older embla versions is rejected at run time.
 */
import { type Attachment, type Element } from '@lapisui/core';
import { startCarousel } from '#carousel';

export interface CarouselOptions {
  /** Snap alignment of a slide in the viewport (default "center"). */
  align?: 'start' | 'center' | 'end' | undefined;
  /** Wrap from the last slide to the first (default false). */
  loop?: boolean | undefined;
  containScroll?: false | 'trimSnaps' | 'keepSnaps' | undefined;
  startIndex?: number | undefined;
  /** false: no drag (the API still scrolls). */
  watchDrag?: boolean | undefined;
}
/** The controls of a running carousel (a subset of EmblaCarouselType). */
export interface CarouselApi {
  scrollNext(): void;
  scrollPrev(): void;
  scrollTo(index: number): void;
  selectedScrollSnap(): number;
  scrollSnapList(): number[];
  canScrollNext(): boolean;
  canScrollPrev(): boolean;
  /** "select" when the selected snap changes; returns the unsubscribe. */
  on(event: 'select', listener: (api: CarouselApi) => void): () => void;
}
export function checkCarouselOptions(options: CarouselOptions): CarouselOptions {
  const contain = options.containScroll as unknown;
  if (contain !== undefined && contain !== false && contain !== 'trimSnaps' && contain !== 'keepSnaps') {
    throw new TypeError('carousel containScroll must be false, "trimSnaps" or "keepSnaps" (embla 8: true is no longer accepted)');
  }
  const align = options.align as unknown;
  if (align !== undefined && align !== 'start' && align !== 'center' && align !== 'end') throw new TypeError('carousel align must be "start", "center" or "end"');
  return options;
}
/** `onApi` receives the controls once the carousel runs. */
export function carousel(options: CarouselOptions = {}, onApi?: (api: CarouselApi) => void): Attachment<Element> {
  checkCarouselOptions(options);
  return element => startCarousel(element, options, onApi);
}
export { snapOffsets } from './carousel-snaps.js';
