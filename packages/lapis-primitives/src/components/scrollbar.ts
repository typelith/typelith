/** The sizes and the drag of a scrollbar (ScrollArea). */
export interface Sizes {
  /** The height that shows. */
  readonly view: number;
  /** The largest scroll offset. */
  readonly max: number;
}
const LEAST = 24;
/** Whether there is anything to scroll to. */
export const overflows = (s: Sizes): boolean => s.view > 0 && s.max > 0.5;
export const thumbLength = (s: Sizes): number => Math.min(s.view, Math.max(LEAST, s.view * s.view / (s.view + s.max)));
/** A page keeps an eighth of what showed. */
export const page = (view: number): number => view * 0.875;

/**
 * One drag of the thumb: from the place of the pointer to the scroll offset. The thumb keeps its length and stays under the pointer: a
 * list that measures its rows as they come into view changes its height all the time, and a thumb that followed that would run away.
 * The way left to the end of the track is spread over the way left to the end of the content, so the ends still meet.
 */
export class ThumbDrag {
  /** The top of the thumb in its track. */
  place: number;
  /** `travel`: how far the thumb goes in its track. */
  constructor(readonly travel: number, place: number, pointer: number) {
    this.place = Math.min(travel, Math.max(0, place));
    this.grip = pointer - this.place;
  }
  /** Where on the thumb it is held. */
  private readonly grip: number;
  /** The offset to scroll to, now that the pointer is there. */
  move(pointer: number, offset: number, max: number): number {
    offset = Math.min(max, Math.max(0, offset));
    const place = Math.min(this.travel, Math.max(0, pointer - this.grip)), from = this.place, by = place - from;
    this.place = place;
    if (place >= this.travel) return max;
    if (place <= 0) return 0;
    const step = by > 0 ? (max - offset) / (this.travel - from) : offset / from;
    return Math.min(max, Math.max(0, offset + by * step));
  }
}
