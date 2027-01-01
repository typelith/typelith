import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed, type UserAction } from "@lapisui/capability-types";
import { currentLifecycle, type WindowLifecycle } from "@lapisui/core/window-runtime";

export function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }

/** The window of the running surface. */
export function mounted(): WindowLifecycle {
  const window = currentLifecycle();
  if (!window?.mounted) throw new PlatformError("SYSTEM_POLICY", "the application has no open window: render() opens it");
  return window;
}

export async function activate(window: WindowLifecycle, after?: UserAction): Promise<void> {
  if (!window.activate(after)) throw new PlatformError("UNSUPPORTED_OS", "there is no window that the desktop could bring to the front");
}

/** The methods of an app that draws its own title bar. */
export function titleBar(window: WindowLifecycle) {
  const request = async (what: "system" | "app" | "move" | "minimize" | "maximize" | "menu"): Promise<void> => {
    if (!window.titleBar(what)) throw new PlatformError("UNSUPPORTED_OS", "the title bar of this window is the desktop's");
  };
  return {
    setTitleBar: (by: "system" | "app") => request(by), beginMove: () => request("move"),
    minimize: () => request("minimize"), toggleMaximize: () => request("maximize"), showMenu: () => request("menu"),
  };
}

export function events(window: WindowLifecycle): Feed<Contract.WindowEvent> {
  type Item = IteratorResult<Contract.WindowEvent>;
  const queue: Contract.WindowEvent[] = [];
  const readers: ((value: Item) => void)[] = [];
  let done = false;
  function finish() {
    done = true;
    for (const resolve of readers.splice(0)) resolve({ done: true, value: undefined });
  }
  const unsubscribe = window.observe(event => {
    const reader = readers.shift();
    if (reader) reader({ done: false, value: event });
    // a drag resizes on every frame: a slow reader needs to hear it once
    else if (event.type !== "resize" || queue.at(-1)?.type !== "resize") queue.push(event);
    if (event.type === "closed") finish();
  });
  async function close() { unsubscribe(); queue.length = 0; finish(); }
  return {
    close, [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<Item> {
          const value = queue.shift();
          if (value) return { done: false, value };
          if (done) return { done: true, value: undefined };
          return new Promise<Item>(resolve => readers.push(resolve));
        },
        async return() { await close(); return { done: true, value: undefined }; },
      };
    },
  };
}

export async function openWindow(): Promise<never> { return fail(); }
/** Null: no platform has these methods yet. */
export function asDesktopWindow(): null { return null; }

openWindow satisfies typeof Contract.openWindow;
asDesktopWindow satisfies typeof Contract.asDesktopWindow;
