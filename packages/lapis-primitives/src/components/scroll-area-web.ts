/** #scroll-area, Web entry: the browser has a scrollbar of its own. */
import { Scroll, type Child, type ScrollProps } from '@lapisui/core';
import type { PartProps } from './shared.js';

export function Area(p: ScrollProps): Child { return Scroll(p); }
export function Bar(_p: PartProps): Child { return null; }
export function Thumb(_p: PartProps): Child { return null; }
