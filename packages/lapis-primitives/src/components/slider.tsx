/**
 * Slider: a value in [min, max] on `step`s. The thumb is role="slider" with aria-valuemin / max / now and
 * aria-orientation; Arrow keys move one step, PageUp / PageDown ten, Home / End to the ends. A press on the root (track) jumps there and
 * dragging follows the pointer (captured); onValueCommit reports the value when the key or the drag ends.
 */
import { createContext, type Child, type ViewProps as BaseViewProps, type Element, type Event, type KeyboardEvent, type PointerEvent } from '@lapisui/core';
import { Controllable, renderPart, flag, later } from './shared.js';

export interface SliderProps extends ViewProps {
  value?: number; defaultValue?: number; onValueChange?: (value: number) => void;
  /** The value when a key press or a drag ends. */
  onValueCommit?: (value: number) => void;
  min?: number; max?: number; step?: number;
  orientation?: 'horizontal' | 'vertical';
  disabled?: boolean;
}
/** How many decimals a number is written with, also as `1e-7`. */
function decimals(value: number): number {
  const [digits, exponent] = String(value).split('e'), dot = digits!.indexOf('.');
  return Math.max(0, (dot < 0 ? 0 : digits!.length - dot - 1) - Number(exponent ?? 0));
}
class SliderState {
  readonly value: Controllable<number>;
  dragging = -1;
  constructor(readonly props: SliderProps) {
    if (!(this.max > this.min)) throw new RangeError('Slider max must be greater than min');
    if (!(this.step > 0) || !Number.isFinite(this.step)) throw new RangeError('Slider step must be finite and positive');
    this.value = new Controllable(() => props.value, this.snap(props.defaultValue ?? this.min), () => props.onValueChange);
  }
  get min(): number { return this.props.min ?? 0; }
  get max(): number { return this.props.max ?? 100; }
  get step(): number { return this.props.step ?? 1; }
  get vertical(): boolean { return this.props.orientation === 'vertical'; }
  /** Clamped to the range and rounded to a step from min (decimals of the step and of min, so 0.1 steps give 0.3, not 0.30000000000000004). */
  snap(raw: number): number {
    const steps = Math.round((Math.min(this.max, Math.max(this.min, raw)) - this.min) / this.step);
    const at = Number((this.min + steps * this.step).toFixed(Math.min(100, Math.max(decimals(this.min), decimals(this.step)))));
    return Math.min(this.max, Math.max(this.min, at));
  }
  /** A controlled value out of the range shows at its end. */
  within(value: number): number { return Math.min(this.max, Math.max(this.min, value)); }
  thumb: Element | undefined;
  percent(): number { return (this.within(this.value.value) - this.min) / (this.max - this.min) * 100; }
  set(raw: number): void { this.value.set(this.snap(raw)); }
  commit(): void { this.props.onValueCommit?.(this.value.peek()); }
}
const SliderContext = createContext<SliderState | undefined>(undefined);
function need(part: string): SliderState {
  const value = SliderContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <Slider>');
  return value;
}
export function Slider(p: SliderProps): Child {
  return later(() => {
    const s = new SliderState(p);
    const at = (element: Element, e: PointerEvent): number => {
      const rect = element.getBoundingClientRect();
      const ratio = s.vertical ? 1 - (e.clientY - rect.top) / (rect.height || 1) : (e.clientX - rect.left) / (rect.width || 1);
      return s.min + Math.min(1, Math.max(0, ratio)) * (s.max - s.min);
    };
    const down = (e: PointerEvent<Element>): void => {
      if (p.disabled || e.button > 0) return;
      // the keys carry on from the press: the thumb takes the focus, not what is under the pointer
      e.preventDefault(); s.thumb?.focus({ focusVisible: false });
      s.dragging = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); s.set(at(e.currentTarget, e));
    };
    const move = (e: PointerEvent<Element>): void => { if (s.dragging === e.pointerId) s.set(at(e.currentTarget, e)); };
    const up = (e: PointerEvent<Element>): void => { if (s.dragging !== e.pointerId) return; s.dragging = -1; e.currentTarget.releasePointerCapture(e.pointerId); s.commit(); };
    const cancel = (): void => { s.dragging = -1; };
    const orientation = (): string => p.orientation ?? 'horizontal';
    return SliderContext.Provider({ value: s, children: renderPart('view', p, {
      attrs: [['data-orientation', orientation], ['data-disabled', () => flag(p.disabled)]],
      on: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel },
    }) });
  });
}
function Track(p: ViewProps): Child {
  return later(() => {
    const s = need('Slider.Track'), orientation = (): string => s.props.orientation ?? 'horizontal';
    return renderPart('view', p, { attrs: [['data-orientation', orientation]] });
  });
}
/** The filled part: positioned from the start of the track to the value (left / width, or bottom / height when vertical). */
function Range(p: ViewProps): Child {
  return later(() => {
    const s = need('Slider.Range'), orientation = (): string => s.props.orientation ?? 'horizontal';
    return renderPart('view', p, {
      attrs: [['data-orientation', orientation]],
      style: () => s.vertical ? { position: 'absolute', bottom: '0%', height: s.percent() + '%' } : { position: 'absolute', left: '0%', width: s.percent() + '%' },
    });
  });
}
function Thumb(p: ViewProps): Child {
  return later(() => {
    const s = need('Slider.Thumb'), orientation = (): 'horizontal' | 'vertical' => s.props.orientation ?? 'horizontal';
    const key = (event: Event): void => {
      if (s.props.disabled) return;
      const key = (event as KeyboardEvent).key, now = s.within(s.value.peek());
      const next = key === 'ArrowRight' || key === 'ArrowUp' ? now + s.step : key === 'ArrowLeft' || key === 'ArrowDown' ? now - s.step
        : key === 'PageUp' ? now + s.step * 10 : key === 'PageDown' ? now - s.step * 10 : key === 'Home' ? s.min : key === 'End' ? s.max : undefined;
      if (next === undefined) return;
      event.preventDefault(); s.set(next); s.commit();
    };
    const base = { role: 'slider' as const, get tabIndex() { return s.props.disabled ? undefined : 0; } };
    const state = { get valueMin() { return s.min; }, get valueMax() { return s.max; }, get valueNow() { return s.within(s.value.value); }, get orientation() { return orientation(); },
      get disabled() { return s.props.disabled ? 'focusable' as const : undefined; } };
    return renderPart('view', p, {
      base, state, use: [element => { s.thumb = element; }],
      attrs: [['data-orientation', orientation], ['data-disabled', () => flag(s.props.disabled)]],
      style: () => s.vertical ? { position: 'absolute', bottom: s.percent() + '%' } : { position: 'absolute', left: s.percent() + '%' },
      on: { onKeyDown: key },
    });
  });
}
Slider.Track = Track;
Slider.Range = Range;
Slider.Thumb = Thumb;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
