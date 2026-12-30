/** toast() and <Toaster>: a session queue of notifications, shown in window.topLayer above every layer and modal.
 *  The first-order API follows sonner (toast.success / .error / .info / .warning / .loading / .promise, stacking with an expanded state,
 *  swipe to dismiss) without React: the same headless parts on the Web and the native host. */
import { a11y, focusWithin, For, Portal, Text, View, Window, type ClassValue, type Child, type ViewProps as BaseViewProps, type MouseEvent, swipe } from '@lapisui/core';
import { inWindow, sessionService } from '@lapisui/core/bridge';
import { Button } from './button.js';
import { computed, defer, effect, signal, untracked } from '@lapisui/core/signals';
import { currentHost, renderPart, later, uid } from './shared.js';
import { dismissBranch } from './behaviors.js';

export interface ToastAction { label: string; onClick: (event: MouseEvent) => void }
export interface ToastOptions {
  description?: string;
  /** Milliseconds before it closes (default: the Toaster's duration); Infinity keeps it until dismissed. */
  duration?: number;
  /** A button; clicking it closes the toast unless its handler calls preventDefault(). */
  action?: ToastAction;
  /** Same id replaces an existing toast. */
  id?: string;
  /** data-type of the toast (styling hook); `loading` toasts default to staying until replaced or dismissed. */
  type?: ToastType;
}
export type ToastType = 'default' | 'success' | 'error' | 'info' | 'warning' | 'loading';
/** Messages of toast.promise: a fixed text, or one made from the result / the rejection reason. */
export interface ToastPromiseMessages<T> {
  loading: string;
  success: string | ((value: T) => string);
  error: string | ((reason: unknown) => string);
  description?: string;
}
export interface ToastHandle { readonly id: string; dismiss(): void }
export interface ToastPromiseHandle<T> extends ToastHandle {
  /** The original promise's outcome, after the toast has switched to success or error. */
  unwrap(): Promise<T>;
}
export class ToastRecord {
  constructor(readonly id: string, readonly message: string, readonly options: ToastOptions) {}
  get type(): ToastType { return this.options.type ?? 'default'; }
}
export class ToastQueue {
  private readonly queue = signal<readonly ToastRecord[]>([]);
  list(): readonly ToastRecord[] { return this.queue.value; }
  dismiss(id?: string): void { this.queue.value = id === undefined ? [] : this.queue.peek().filter(t => t.id !== id); }
  show(message: string, options: ToastOptions = {}): ToastHandle {
    return this.publish(new ToastRecord(options.id ?? uid('toast'), message, options));
  }
  private publish(record: ToastRecord): ToastHandle {
    const id = record.id;
    this.queue.value = [...this.queue.peek().filter(t => t.id !== id), record];
    return { id, dismiss: () => this.dismiss(id) };
  }
  private loadingRecord(message: string, options: ToastOptions): ToastRecord {
    return new ToastRecord(options.id ?? uid('toast'), message, { duration: Infinity, ...options, type: 'loading' });
  }
  loading(message: string, options: ToastOptions = {}): ToastHandle {
    return this.publish(this.loadingRecord(message, options));
  }
  success(message: string, options?: ToastOptions): ToastHandle { return this.show(message, { ...options, type: 'success' }); }
  error(message: string, options?: ToastOptions): ToastHandle { return this.show(message, { ...options, type: 'error' }); }
  info(message: string, options?: ToastOptions): ToastHandle { return this.show(message, { ...options, type: 'info' }); }
  warning(message: string, options?: ToastOptions): ToastHandle { return this.show(message, { ...options, type: 'warning' }); }
  /** A loading toast that becomes a success or error toast (same id) when the promise settles. A dismissed toast stays dismissed, and one
   *  that another toast of the id has replaced leaves that one alone. */
  promise<T>(promise: Promise<T>, messages: ToastPromiseMessages<T>, options: ToastOptions = {}): ToastPromiseHandle<T> {
    const description = messages.description ?? options.description;
    const loading = this.loadingRecord(messages.loading, description === undefined ? options : { ...options, description });
    const handle = this.publish(loading);
    const settle = (type: ToastType, message: string): void => {
      if (!this.queue.peek().includes(loading)) return;
      // The settled toast keeps the caller's options (its own duration, not loading's Infinity) under the same id.
      this.show(message, { ...options, ...description === undefined ? {} : { description }, id: handle.id, type });
    };
    const failed = (reason: unknown): void => {
      try { settle('error', typeof messages.error === 'function' ? messages.error(reason) : messages.error); }
      catch (error) { settle('error', String(error)); throw error; }
    };
    const result = promise.then(
      value => {
        // a formatter that throws is an error too: the loading toast must not stay for ever
        try { settle('success', typeof messages.success === 'function' ? messages.success(value) : messages.success); }
        catch (error) { failed(error); throw error; }
        return value;
      },
      (reason: unknown) => { failed(reason); throw reason; },
    );
    result.catch(() => undefined); // the rejection is the caller's through unwrap()
    return { id: handle.id, dismiss: handle.dismiss, unwrap: () => result };
  }
}

/** The queue of the caller's window. After an `await` there is no window to go by: then that of the main window, or, when every window is
 *  closed, one that nobody sees. With several windows, capture the queue during render to stay in this one. */
export function toasts(): ToastQueue {
  return inWindow(() => sessionService('@lapisui/primitives/toast', () => new ToastQueue())) ?? new ToastQueue();
}
export function toast(message: string, options?: ToastOptions): ToastHandle { return toasts().show(message, options); }
toast.dismiss = (id?: string): void => toasts().dismiss(id);
toast.list = (): readonly ToastRecord[] => toasts().list();
toast.promise = <T,>(promise: Promise<T>, messages: ToastPromiseMessages<T>, options?: ToastOptions) => toasts().promise(promise, messages, options);
toast.loading = (message: string, options?: ToastOptions) => toasts().loading(message, options);
toast.success = (message: string, options?: ToastOptions) => toasts().success(message, options);
toast.error = (message: string, options?: ToastOptions) => toasts().error(message, options);
toast.info = (message: string, options?: ToastOptions) => toasts().info(message, options);
toast.warning = (message: string, options?: ToastOptions) => toasts().warning(message, options);

export function Toast(p: ViewProps & { type?: ToastType }): Child {
  const urgent = p.type === 'error';
  const live = urgent ? 'assertive' : 'polite';
  const base = { role: urgent ? 'alert' as const : 'status' as const }, state = { live: live as 'assertive' | 'polite', atomic: true };
  return renderPart('view', p, { base, state, attrs: [['data-type', () => p.type ?? 'default']] });
}
export type ToastPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
export interface ToasterProps extends ViewProps {
  /** data-position of the viewport (placement is the user's class). Default "bottom-right". */
  position?: ToastPosition;
  /** At most this many toasts show; the newest ones (default 3). */
  max?: number;
  /** Default duration in ms (default 4000). Timers pause while the pointer or focus is in the viewport. */
  duration?: number;
  classes?: { toast?: ClassValue; title?: ClassValue; description?: ClassValue; action?: ClassValue; close?: ClassValue };
  /** Content of each toast's close button (aria-label "Close"; default "×"). */
  closeContent?: Child;
  /** Show every toast fanned out (data-expanded) instead of only while the pointer or focus is in the viewport. */
  expand?: boolean;
  /** Swipe directions that dismiss a toast (default ["right"]); [] disables swiping. */
  swipeDirections?: readonly ('left' | 'right' | 'up' | 'down')[];
}
/** The viewport: role="region" in window.topLayer, newest toast last, role="status" for each (role="alert" for errors). Presses on it
 *  never dismiss menus. Stacking is styled from data attributes: data-index (0 = newest), data-front, data-type, and the viewport's
 *  data-expanded while hovered / focused (or always with `expand`); the fan itself is the user's CSS. */
export function Toaster(p: ToasterProps): Child {
  return later(() => {
    const host = currentHost(), queue = toasts(), remove = (id: string): void => queue.dismiss(id);
    const pauseReasons = signal(0);
    const timers = new Map<ToastRecord, { remainingMs: number; started: number; timer?: number | undefined }>();
    const visible = computed(() => { const all = queue.list(), max = p.max ?? 3; return all.length > max ? all.slice(all.length - max) : all; });
    effect(() => {
      const shown = visible.value, paused = pauseReasons.value !== 0;
      untracked(() => {
        for (const [record, clock] of timers) {
          if (!shown.includes(record)) {
            if (clock.timer !== undefined) host.cancelTimer(clock.timer);
            timers.delete(record);
          } else if (paused && clock.timer !== undefined) {
            host.cancelTimer(clock.timer);
            clock.remainingMs = Math.max(0, clock.remainingMs - (host.now() - clock.started));
            clock.timer = undefined;
          }
        }
        if (paused) return;
        for (const record of shown) {
          const clock = timers.get(record) ?? { remainingMs: record.options.duration ?? p.duration ?? 4000, started: 0 };
          if (clock.timer !== undefined || !Number.isFinite(clock.remainingMs)) continue;
          clock.started = host.now();
          clock.timer = host.timer(() => { timers.delete(record); remove(record.id); }, clock.remainingMs);
          timers.set(record, clock);
        }
      });
    });
    defer(() => { for (const clock of timers.values()) if (clock.timer !== undefined) host.cancelTimer(clock.timer); });
    const pause = (bit: number): void => { pauseReasons.value = pauseReasons.peek() | bit; };
    const resume = (bit: number): void => { pauseReasons.value = pauseReasons.peek() & ~bit; };
    const index = (t: ToastRecord): number => { const all = visible.value; return all.length - 1 - all.findIndex(x => x.id === t.id); };
    const one = (t: ToastRecord): Child => {
      const use = (p.swipeDirections ?? ['right']).map(direction => swipe({ direction, onSwipe: () => remove(t.id) }));
      const message = t.message, description = t.options.description, action = t.options.action, close = p.closeContent ?? '×';
      const details = description === undefined ? null : <Text class={p.classes?.description}>{description}</Text>;
      const act = (event: MouseEvent): void => { action!.onClick(event); if (!event.defaultPrevented) remove(t.id); };
      const actionButton = action === undefined ? null : <Button class={p.classes?.action} onClick={act}>{action.label}</Button>;
      const urgent = t.type === 'error';
      return <View class={p.classes?.toast} use={[a11y({ role: urgent ? 'alert' : 'status', live: urgent ? 'assertive' : 'polite', atomic: true }), ...use]} data-state="open" data-type={t.type} data-index={index(t)} data-front={index(t) === 0 ? '' : undefined}>
        <Text class={p.classes?.title}>{message}</Text>
        {details}
        {actionButton}
        <Button aria-label="Close" class={p.classes?.close} onClick={() => remove(t.id)}>{close}</Button>
      </View>;
    };
    const items = For({ get each() { return visible.value; }, children: one });
    const expanded = (): '' | undefined => p.expand || pauseReasons.value ? '' : undefined, position = (): string => p.position ?? 'bottom-right';
    const enter = (): void => pause(1), leave = (): void => resume(1);
    // focus inside the viewport pauses the timers until it leaves the viewport (focusWithin)
    const own = [dismissBranch, focusWithin({ onChange: within => { if (within) pause(2); else resume(2); } })];
    const base = { role: 'region' as const, tabIndex: -1, label: 'Notifications' };
    return Portal({ target: Window.topLayer, children: renderPart('view', p, {
      base, attrs: [['data-position', position], ['data-expanded', expanded]],
      use: own,
      on: { onPointerEnter: enter, onPointerLeave: leave },
      children: items,
    }) });
  });
}
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
