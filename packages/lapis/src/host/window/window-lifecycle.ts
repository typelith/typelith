import { guard } from '../../runtime/callbacks.js';
import { currentOwner } from '../../signals/core.js';
/** A surface owns one synchronous veto point. Feed consumers observe its result. */
export interface CloseRequest {
  readonly type: 'close-requested';
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}
export type LifecycleEvent = CloseRequest | { type: 'focus' | 'blur' | 'resize' | 'closed' };

/** Something the user did outside the window, with the token the desktop gave for it (Wayland, X11 startup notification). */
export interface UserAction { readonly activationToken?: string }

/** Who draws the title bar, and what an app that draws it asks of the window. The numbers are those of `title_bar` in crates/lapis. */
export const TITLE_BAR = { system: 0, app: 1, move: 2, minimize: 3, maximize: 4, menu: 5 } as const;

export class WindowLifecycle {
  private readonly guards = new Set<(request: CloseRequest) => void>();
  private readonly observers = new Set<(event: LifecycleEvent) => void>();
  private ended = false;
  private controller: AbortController | undefined;
  private commit: (() => void) | undefined;
  private nativeHandle: (() => bigint) | undefined;
  private title: ((title: string) => boolean) | undefined;
  private front: ((action?: UserAction) => boolean) | undefined;
  private bar: ((ask: number) => boolean) | undefined;

  bind(commit: () => void, nativeHandle?: () => bigint, setTitle?: (title: string) => boolean, activate?: (action?: UserAction) => boolean,
    titleBar?: (ask: number) => boolean): void {
    this.commit = commit;
    this.nativeHandle = nativeHandle;
    this.title = setTitle;
    this.front = activate;
    this.bar = titleBar;
  }
  get mounted(): boolean { return this.commit !== undefined; }
  get closing(): AbortSignal {
    if (!this.controller) {
      this.controller = new AbortController();
      if (this.ended) this.controller.abort();
    }
    return this.controller.signal;
  }
  nativeWindow(): bigint { return this.nativeHandle?.() ?? 0n; }
  /** False where the platform's window does not take a title this way. */
  setTitle(title: string): boolean { return this.title?.(title) ?? false; }
  /** Brings the window to the front after a user action; without one it only asks for attention. False where the platform cannot. */
  activate(action?: UserAction): boolean { return this.front?.(action) ?? false; }
  /** False where the title bar stays the desktop's. */
  titleBar(ask: keyof typeof TITLE_BAR): boolean { return this.bar?.(TITLE_BAR[ask]) ?? false; }
  /** The window gained or lost the focus, or has a new size. */
  notify(type: 'focus' | 'blur' | 'resize'): void {
    for (const observe of [...this.observers]) observe({ type });
  }
  close(): void { this.commit?.(); }
  guard(handler: (request: CloseRequest) => void): () => void {
    // A guard that fails keeps the window, as one that prevents does.
    const owner = currentOwner(), entry = (request: CloseRequest): void => guard(() => {
      try { handler(request); } catch (error) { request.preventDefault(); throw error; }
    }, owner);
    if (!this.ended) this.guards.add(entry);
    return () => { this.guards.delete(entry); };
  }
  observe(handler: (event: LifecycleEvent) => void): () => void {
    const owner = currentOwner(), entry = (event: LifecycleEvent): void => guard(() => handler(event), owner);
    if (this.ended) entry({ type: 'closed' });
    else this.observers.add(entry);
    return () => { this.observers.delete(entry); };
  }
  /** The user asks to close. A guard that prevents it, or throws, keeps the window; the next request asks the guards again. */
  request(cancel: () => void): void {
    if (!this.mounted) return;
    let prevented = false, dispatching = true;
    const event: CloseRequest = {
      type: 'close-requested',
      get defaultPrevented() { return prevented; },
      preventDefault() { if (dispatching) prevented = true; },
    };
    try {
      for (const ask of [...this.guards]) {
        if (this.ended) return;
        ask(event);
      }
    } finally {
      dispatching = false;
      if (!this.ended) {
        for (const observe of [...this.observers]) observe(event);
        if (prevented) cancel();
        else this.close();
      }
    }
  }
  finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.commit = undefined;
    this.nativeHandle = undefined;
    this.title = undefined;
    this.front = undefined;
    this.guards.clear();
    this.controller?.abort();
    for (const observe of [...this.observers]) observe({ type: 'closed' });
    this.observers.clear();
  }
}

// Share the native owner's existing async context without loading the compositor
// from a capability package (which can also be imported outside a render).
interface Owner { readonly lifecycle: WindowLifecycle }
export const surfaceOwners: {
  context?: { getStore(): Owner | undefined };
  primary?: Owner | undefined;
} = {};
export function currentLifecycle(): WindowLifecycle | undefined {
  return (surfaceOwners.context?.getStore() ?? surfaceOwners.primary)?.lifecycle;
}
