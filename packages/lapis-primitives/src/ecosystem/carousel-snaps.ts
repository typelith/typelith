/** Snap positions shared by the native carousel and its tests: slide rects along the container → container offsets (≤ 0). */
import type { CarouselOptions } from './carousel.js';

export interface SlideBox { start: number; size: number }
/** Offsets of the container for each slide; with containScroll the ends are clamped to the content ("trimSnaps" also drops
 *  duplicate end snaps, "keepSnaps" keeps one per slide). */
export function snapOffsets(slides: readonly SlideBox[], viewport: number, options: CarouselOptions): number[] {
  if (slides.length === 0) return [0];
  const content = Math.max(...slides.map(s => s.start + s.size)), align = options.align ?? 'center', max = Math.max(0, content - viewport);
  const raw = slides.map(s => align === 'start' ? s.start : align === 'end' ? s.start + s.size - viewport : s.start + s.size / 2 - viewport / 2);
  const contain = options.loop ? false : options.containScroll ?? 'trimSnaps';
  if (contain === false) return raw.map(v => -v);
  const clamped = raw.map(v => Math.min(max, Math.max(0, v)));
  if (contain === 'keepSnaps') return clamped.map(v => -v);
  const out: number[] = [];
  for (const v of clamped) if (out.length === 0 || Math.abs(-v - out[out.length - 1]!) > 0.5) out.push(-v);
  return out;
}
