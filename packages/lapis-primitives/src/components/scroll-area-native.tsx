/** #scroll-area, native entry (`lith` condition). Scrolling moves the thumb on the compositor thread; nothing is rendered for it. */
import { createContext, ResizeObserver, Scroll, Show, View, Window, type Child, type CSSProperties, type Element, type PointerEvent, type ScrollElement, type ScrollProps } from '@lapisui/core';
import { boundToWindow, scrollLimit } from '@lapisui/core/bridge';
import { derive, motionValue, type MotionValue } from '@lapisui/core/motion';
import { computed, defer, signal } from '@lapisui/core/signals';
import { later, renderPart, uid, type PartProps } from './shared.js';
import { overflows, page, thumbLength, ThumbDrag, type Sizes } from './scrollbar.js';

/** How long the scrollbar stays after the content stopped. */
const LINGER = 800;

class AreaState {
  readonly offset: MotionValue;
  readonly shown = motionValue(0);
  /** What a step of the content is on the track. */
  private readonly scale = motionValue(0);
  private readonly limit = motionValue(0);
  readonly track: MotionValue;
  readonly place: MotionValue;
  /** The top of the thumb while it is dragged. */
  readonly held = motionValue(0);
  readonly sizes = signal<Sizes>({ view: 0, max: 0 });
  /** Where the content stands, for a screen reader: it changes when the scrolling stops. */
  readonly settled = signal(0);
  readonly dragging = signal(false);
  drag: ThumbDrag | undefined;
  /** What the scrollbar says that it scrolls. */
  readonly id = uid('scroll');
  root: ScrollElement | undefined;
  private hovered = false;
  private visible = false;
  private moved = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly props: ScrollProps) {
    this.offset = props.scrollY ?? motionValue(0);
    this.track = derive([this.offset, this.limit], (y, max) => Math.min(max, Math.max(0, y)));
    this.place = derive([this.track, this.scale], (y, k) => y * k);
    let seen = this.offset.peek();
    const watch = this.offset.subscribe(value => {
      if (value === seen) return;
      seen = value;
      this.moved = performance.now();
      this.show();
    });
    defer(() => { watch.unsubscribe(); clearTimeout(this.timer); });
  }
  max(): number { return this.root ? scrollLimit(this.root, 1) : 0; }
  measure(): void {
    if (this.root === undefined) return;
    const max = this.max();
    if (max !== this.limit.peek()) this.limit.jump(max);
    if (this.dragging.peek()) return;
    const view = this.root.getBoundingClientRect().height, old = this.sizes.peek();
    if (view === old.view && max === old.max) return;
    const sizes = { view, max };
    this.sizes.value = sizes;
    this.scale.jump(max > 0 ? (view - thumbLength(sizes)) / max : 0);
  }
  // Bound to its window here: it also runs from a timer and from a scroll by the program, where there is no window to ask.
  private readonly fade = boundToWindow((to: number): void => {
    void this.shown.animateTo(to, Window.reducedMotion ? { type: false } : { duration: to ? 0.1 : 0.3 });
  });
  private show(): void {
    if (!this.visible) { this.visible = true; this.fade(1); }
    if (this.timer === undefined) this.wait(LINGER);
  }
  /** One timer for all of a scroll: each frame of it only writes down the time. */
  private wait(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const left = this.moved + LINGER - performance.now();
      if (left > 0) { this.wait(left); return; }
      this.settled.value = Math.round(this.track.peek());
      if (this.hovered || this.dragging.peek()) return;
      this.visible = false;
      this.fade(0);
    }, ms);
  }
  hover(on: boolean): void {
    this.hovered = on;
    if (!on) this.moved = performance.now();
    this.show();
  }
  scrollBy(top: number): void { this.root?.scrollTo({ top: this.track.peek() + top, behavior: Window.reducedMotion ? 'instant' : 'smooth' }); }
  end(): void {
    if (this.drag === undefined) return;
    this.drag = undefined;
    this.dragging.value = false;
    this.moved = performance.now();
    this.measure();
    this.show();
  }
}
const AreaContext = createContext<AreaState | undefined>(undefined);
function need(part: string): AreaState {
  const value = AreaContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <ScrollArea>');
  return value;
}

export function Area(p: ScrollProps): Child {
  if (p.horizontal) return Scroll(p);
  return later(() => {
    const s = new AreaState(p);
    const watch = (element: Element): void => {
      const observer = new ResizeObserver(() => s.measure());
      observer.observe(element);
      defer(() => observer.disconnect());
    };
    const root = (element: ScrollElement): void => {
      s.root = element;
      watch(element);
      defer(() => { s.root = undefined; });
    };
    const style = (): CSSProperties => ({ position: 'relative', ...p.style });
    return AreaContext.Provider({ value: s, get children() {
      return <Scroll {...p} id={p.id ?? s.id} scrollY={s.offset} style={style()} use={[root, ...[p.use ?? []].flat()]}>
        <View use={watch} style={{ display: 'flex', flexDirection: 'column', minHeight: '100%', flexShrink: 0 }}>{p.children}</View>
      </Scroll>;
    } });
  });
}
export function Bar(p: PartProps): Child {
  return later(() => {
    const s = AreaContext.value;
    if (s === undefined) return null;
    const press = (e: PointerEvent<Element>): void => {
      if (e.pointerType === 'touch' || e.button !== 0) return;
      // The press is on the bar, not on the text under it.
      e.preventDefault();
      e.stopPropagation();
      const sizes = s.sizes.peek(), length = thumbLength(sizes), travel = sizes.view - length;
      if (s.offset.readonly || travel <= 0) return;
      const at = e.clientY - (s.root?.getBoundingClientRect().top ?? 0);
      const top = s.place.peek();
      if (at < top || at > top + length) { s.scrollBy(at < top ? -page(sizes.view) : page(sizes.view)); return; }
      s.offset.stop();
      s.drag = new ThumbDrag(travel, top, at);
      s.held.jump(s.drag.place);
      s.dragging.value = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent<Element>): void => {
      if (s.drag === undefined) return;
      const at = e.clientY - (s.root?.getBoundingClientRect().top ?? 0);
      s.offset.set(s.drag.move(at, s.offset.peek(), s.max()));
      s.held.set(s.drag.place);
    };
    const there = computed(() => overflows(s.sizes.value));
    return <Show when={there.value}>{() => renderPart('view', p, {
      base: { role: 'scrollbar' },
      state: { get controls() { return s.props.id ?? s.id; }, orientation: 'vertical', valueMin: 0, get valueMax() { return Math.round(s.sizes.value.max); }, get valueNow() { return Math.min(s.settled.value, Math.round(s.sizes.value.max)); } },
      attrs: [['data-orientation', () => 'vertical']],
      style: () => ({ position: 'absolute', top: 0, right: 0, height: '100%', translateY: s.track, opacity: s.shown }),
      on: { onPointerDown: press, onPointerMove: move, onPointerUp: () => s.end(), onPointerCancel: () => s.end(),
        onPointerEnter: e => { if (e.pointerType !== 'touch') s.hover(true); }, onPointerLeave: () => s.hover(false) },
    })}</Show>;
  });
}
export function Thumb(p: PartProps): Child {
  return later(() => {
    const s = need('ScrollArea.Thumb');
    return renderPart('view', p, {
      style: () => ({ height: thumbLength(s.sizes.value), translateY: s.dragging.value ? s.held : s.place }),
    });
  });
}
