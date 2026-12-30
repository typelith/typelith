// Windows: a notification-area icon by shell32 Shell_NotifyIconW, bound by ../gen/windows.gen.ts
// (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots). Each icon runs on its own
// thread (windows-tray-thread.ts: a hidden top-level window, the icon, its native popup menu and the message loop);
// this side reads the icon Source, starts that thread and turns its replies into the TrayHandle's event feeds.
//
// - The icon must be PNG (an icon resource image: CreateIconFromResourceEx); other types are UNSUPPORTED_OPTION.
// - Windows tray icons have no text title: a `title` option (also of update()) or setTitle() is UNSUPPORTED_OPTION (never dropped
//   silently). `iconAsTemplate` is a macOS rendering hint with no Windows meaning and is ignored.
// - Click bounds are Shell_NotifyIconGetRect in logical (96-DPI) coordinates of the icon's monitor.
// - The icon keeps the process alive until close().
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { Worker } from "lith:worker";
import { PostMessageW } from "../gen/windows.gen.js";
import { NativeBlock } from "@typelith/bindgen-windows/win32";
import { WM_UPDATE, encodeUpdate, type TrayReply, type TrayThreadData } from "./windows-tray-protocol.js";

const WM_CLOSE = 0x0010;

async function bytesOf(source: Contract.TrayOptions["icon"]): Promise<Uint8Array> {
  const reader = (await source.openStream()).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function isPng(bytes: Uint8Array): boolean {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  return bytes.length > 8 && signature.every((b, i) => bytes[i] === b);
}

/** `options` as the icon's thread takes them; only the given ones. */
async function changeOf(options: Partial<Contract.TrayOptions>): Promise<Partial<TrayThreadData>> {
  if (options.title !== undefined) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("Windows notification-area icons have no title"));
  }
  const change: Partial<TrayThreadData> = {};
  if (options.icon !== undefined) {
    change.icon = await bytesOf(options.icon);
    if (!isPng(change.icon)) throw new PlatformError("UNSUPPORTED_OPTION", new Error("the tray icon must be a PNG on Windows"));
  }
  if (options.tooltip !== undefined) change.tooltip = options.tooltip;
  if (options.menu !== undefined) change.menu = options.menu;
  if (options.menuOnLeftClick !== undefined) change.menuOnLeftClick = options.menuOnLeftClick;
  return change;
}

/** Subscribers of one icon's events: each events() call gets every event from then on, until it or the icon closes. */
class Events {
  readonly #queues = new Set<{ items: Contract.TrayEvent[]; wake: (() => void) | null; done: boolean }>();
  #ended = false;

  emit(event: Contract.TrayEvent): void {
    for (const q of this.#queues) { q.items.push(event); q.wake?.(); }
  }

  end(): void {
    this.#ended = true;
    for (const q of this.#queues) { q.done = true; q.wake?.(); }
  }

  feed(): Feed<Contract.TrayEvent> {
    const q = { items: [] as Contract.TrayEvent[], wake: null as (() => void) | null, done: this.#ended };
    this.#queues.add(q);
    const close = async (): Promise<void> => { q.done = true; this.#queues.delete(q); q.wake?.(); };
    return {
      close, [Symbol.asyncDispose]: close,
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Contract.TrayEvent>> {
            while (q.items.length === 0 && !q.done) await new Promise<void>(resolve => { q.wake = resolve; });
            q.wake = null;
            const value = q.items.shift();
            return value === undefined ? { done: true, value: undefined } : { done: false, value };
          },
          async return(): Promise<IteratorResult<Contract.TrayEvent>> { await close(); return { done: true, value: undefined }; },
        };
      },
    };
  }
}

/** Threads without an icon. Each new one takes a native callback slot, of which a process has a fixed number (see FfiCallback), so they are
 *  used again; meanwhile they do not keep the process alive. */
const idle: Worker[] = [];

const closed = (): PlatformError => new PlatformError("INTERNAL", new Error("the tray is closed"));

export async function createTray(options: Contract.TrayOptions): Promise<Contract.TrayHandle> {
  const data: TrayThreadData = { icon: new Uint8Array(0), tooltip: "", menu: [], menuOnLeftClick: false, ...await changeOf(options) };
  const worker = idle.pop() ?? new Worker(new URL("./windows-tray-thread.ts", import.meta.url));
  worker.ref();
  const events = new Events();
  const ready = Promise.withResolvers<bigint>();
  const gone = Promise.withResolvers<void>();
  let updated: PromiseWithResolvers<void> | null = null;
  const ended = (): void => {
    worker.off("message", onMessage).off("exit", ended);
    ready.reject(new PlatformError("INTERNAL", new Error("the tray thread ended before the icon was added")));
    updated?.reject(closed());
    events.end();
    gone.resolve();
  };
  const onMessage = (value: unknown): void => {
    const reply = value as TrayReply;
    if (reply.type === "ready") {
      if (reply.error === 0) ready.resolve(BigInt(reply.hwnd));
      else ready.reject(new PlatformError("INTERNAL", new Error("Shell_NotifyIconW(NIM_ADD) failed: Win32 error " + String(reply.error))));
    } else if (reply.type === "updated") {
      if (reply.error === 0) updated?.resolve();
      else updated?.reject(new PlatformError("INTERNAL", new Error("changing the tray icon failed: Win32 error " + String(reply.error))));
    } else if (reply.type === "menu-item") {
      events.emit({ type: "menu-item", id: reply.id });
    } else if (reply.type === "click" || reply.type === "double-click") {
      events.emit({ type: reply.type, button: reply.button, bounds: reply.bounds });
    } else if (reply.type === "restored") {
      if (reply.error !== 0) events.end(); // the icon is gone: nothing will come from it
    } else if (reply.type === "closed") {
      ended();
      worker.unref();
      idle.push(worker);
    }
  };
  worker.on("message", onMessage).on("exit", ended);
  worker.postMessage(data);
  const hwnd = await ready.promise;
  let closing: Promise<void> | null = null;
  let updates: Promise<void> = Promise.resolve();
  const apply = async (options: Partial<Contract.TrayOptions>): Promise<void> => {
    const change = await changeOf(options);
    if (closing !== null) throw closed();
    const block = NativeBlock.of(encodeUpdate(change));
    updated = Promise.withResolvers<void>();
    try {
      if (PostMessageW(hwnd, WM_UPDATE, BigInt(block.size), block.address) === 0) throw closed();
      await updated.promise;
    } finally {
      updated = null;
      block.free();
    }
  };
  const update = (options: Partial<Contract.TrayOptions>): Promise<void> => {
    const done = updates.then(() => apply(options));
    updates = done.catch(() => undefined);
    return done;
  };
  const close = (): Promise<void> => closing ??= (async () => {
    PostMessageW(hwnd, WM_CLOSE, 0n, 0n);
    await gone.promise;
  })();
  return {
    update,
    setTitle: title => update({ title }),
    events: () => events.feed(),
    close, [Symbol.asyncDispose]: close,
  };
}
createTray satisfies typeof Contract.createTray;
