import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError, type Feed } from "@lapisui/capability-types";

export function handle(target: Window, owned: boolean): Contract.AppWindow {
  const lifetime = new AbortController();
  const guards = new Set<(event: Contract.CloseRequest) => void>();
  const observers = new Set<(event: Contract.CloseRequest) => void>();
  function beforeUnload(native: BeforeUnloadEvent) {
    let dispatching = true;
    const event: Contract.CloseRequest = {
      type: "close-requested",
      get defaultPrevented() { return native.defaultPrevented; },
      preventDefault() {
        if (!dispatching) return;
        native.preventDefault();
        native.returnValue = true;
      },
    };
    try {
      for (const handler of [...guards]) handler(event);
    } finally {
      dispatching = false;
      for (const observe of [...observers]) observe(event);
    }
  }
  function subscribe(set: typeof guards, fn: (event: Contract.CloseRequest) => void) {
    if (!lifetime.signal.aborted) {
      if (!guards.size && !observers.size) target.addEventListener("beforeunload", beforeUnload, { signal: lifetime.signal });
      set.add(fn);
    }
    return () => {
      set.delete(fn);
      if (!guards.size && !observers.size) target.removeEventListener("beforeunload", beforeUnload);
    };
  }
  function release() {
    guards.clear();
    observers.clear();
    lifetime.abort();
    if (timer !== undefined) clearInterval(timer);
  }
  // WindowProxy.closed survives navigation, unlike listeners on the child.
  const timer = owned ? setInterval(() => { if (target.closed) release(); }, 250) : undefined;
  async function close() {
    if (lifetime.signal.aborted) return;
    release();
    if (owned && !target.closed) target.close();
  }
  function events(): Feed<Contract.WindowEvent> {
    const listeners = new AbortController();
    const stream = new ReadableStream<Contract.WindowEvent>({
      start(controller) {
        function finish() {
          controller.enqueue({ type: "closed" });
          controller.close();
          listeners.abort();
        }
        const { signal } = listeners;
        if (lifetime.signal.aborted || target.closed) return finish();
        lifetime.signal.addEventListener("abort", finish, { signal });
        signal.addEventListener("abort", subscribe(observers, event => controller.enqueue(event)), { once: true });
        for (const type of ["focus", "blur", "resize"] as const) {
          target.addEventListener(type, () => controller.enqueue({ type }), { signal });
        }
      },
      cancel() { listeners.abort(); },
    });
    const reader = stream.getReader();
    const stop = () => reader.cancel();
    return {
      close: stop, [Symbol.asyncDispose]: stop,
      [Symbol.asyncIterator]() {
        return {
          async next() {
            const item = await reader.read();
            return item.done ? { done: true, value: undefined } : { done: false, value: item.value };
          },
          async return() { await stop(); return { done: true, value: undefined }; },
        };
      },
    };
  }
  const desktops = async (): Promise<never> => { throw new PlatformError("UNSUPPORTED_OS", "the title bar of a page is the browser's"); };
  return {
    events, close, [Symbol.asyncDispose]: close,
    setTitleBar: desktops, beginMove: desktops, minimize: desktops, toggleMaximize: desktops, showMenu: desktops,
    onCloseRequested: handler => subscribe(guards, handler),
    async setTitle(title) {
      if (lifetime.signal.aborted || target.closed) throw new PlatformError("SYSTEM_POLICY");
      try { target.document.title = title; } catch (error) { throw webError(error); }
    },
    async activate(after) {
      if (after === undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a page cannot ask for attention");
      if (lifetime.signal.aborted || target.closed) throw new PlatformError("SYSTEM_POLICY");
      target.focus();
    },
    async setCaptureProtection() { return "unsupported"; },
  };
}

export function currentWindow(): Contract.AppWindow {
  if (!globalThis.window?.document) unsupported();
  return handle(window, false);
}

currentWindow satisfies typeof Contract.currentWindow;
