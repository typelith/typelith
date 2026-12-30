import { attachments, View, type ViewProps, type Child } from '@lapisui/core';
import { carousel, type CarouselApi, type CarouselOptions } from '@lapisui/primitives/carousel';
import { part } from './overrides.js';

export interface CarouselProps extends ViewProps, CarouselOptions {
  onApi?: (api: CarouselApi) => void;
}
export function Carousel(p: CarouselProps): Child {
  const use = attachments(carousel(p, p.onApi), p.use), slides = p.children;
  return <View {...p} role={p.role ?? 'region'} use={use} class={[part('viewport'), p.class]}><View class={part('slides')}>{slides}</View></View>;
}
Carousel.Slide = (p: ViewProps): Child => <View {...p} class={[part('slide'), p.class]} />;
export type { CarouselApi, CarouselOptions };
