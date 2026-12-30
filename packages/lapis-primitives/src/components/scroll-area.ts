/**
 * ScrollArea: a Scroll with a scrollbar. `ScrollArea.Scrollbar` with a `ScrollArea.Thumb` in it goes among the children; it lies over
 * the right edge, shows while the content scrolls or the pointer is on it, and is not there when everything fits. The mouse and a pen
 * drag the thumb and page with the track; a finger scrolls the content. In a browser both parts are nothing: it has its own.
 *
 * On the native hosts the other children are in one column, at least as high as the area: a child that is to fill it grows (`flex-1`).
 * A `horizontal` area has no scrollbar.
 */
import type { Child, ScrollProps } from '@lapisui/core';
import { Area, Bar, Thumb } from '#scroll-area';
import type { PartProps } from './shared.js';

export function ScrollArea(p: ScrollProps): Child { return Area(p); }
ScrollArea.Scrollbar = (p: PartProps): Child => Bar(p);
ScrollArea.Thumb = (p: PartProps): Child => Thumb(p);
