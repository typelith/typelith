// Windows shortcuts:
// - scope "app" (default): window-local shortcuts via Lapis's narrow internal window-key hook (./app.ts -> @lapisui/core/window-runtime).
// - scope "global": user32 RegisterHotKey / UnregisterHotKey (zero permissions, no keyboard hook), bound by ../gen/windows.gen.ts
//   (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots). The registrations live on one
//   hotkey thread (windows-hotkey-thread.ts, a lith:worker blocked in GetMessageW) that is started by the first registration and
//   ends with the last; while any registration is open the process stays alive. Windows never remaps a registered hotkey, so
//   `changes()` yields nothing and ends on close. A chord another program already holds is SYSTEM_POLICY
//   (ERROR_HOTKEY_ALREADY_REGISTERED).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { Worker } from "lith:worker";
import { PostThreadMessageW } from "../gen/windows.gen.js";
import { registerAppShortcut } from "./app.js";
import { parseAccelerator } from "./windows-accelerator.js";
import { WM_LITH_REGISTER, WM_LITH_UNREGISTER, WM_QUIT, type HotkeyReply } from "./windows-hotkey-protocol.js";

const ERROR_HOTKEY_ALREADY_REGISTERED = 1409;

class HotkeyThread {
  readonly #worker: Worker;
  #thread = 0;
  #stopping = false;
  readonly #ready = Promise.withResolvers<void>();
  #readySettled = false;
  #dead: PlatformError | null = null;
  readonly #replies = new Map<number, { resolve: (reply: HotkeyReply) => void; reject: (err: unknown) => void }>();
  readonly handlers = new Map<number, () => void>();

  constructor() {
    this.#worker = new Worker(new URL("./windows-hotkey-thread.ts", import.meta.url));
    this.#worker.on("message", (value: unknown) => { this.#receive(value as HotkeyReply); });
    this.#worker.on("error", (err: unknown) => {
      this.#fail(new PlatformError("INTERNAL", err));
    });
    this.#worker.on("exit", (code?: unknown) => {
      const suffix = typeof code === "number" ? ` (exit ${code})` : "";
      this.#fail(new PlatformError("INTERNAL", new Error("the hotkey thread ended" + suffix)));
    });
  }

  #fail(err: PlatformError): void {
    if (this.#dead !== null) return;
    this.#dead = err;
    if (current === this) current = null;
    if (!this.#readySettled) {
      this.#readySettled = true;
      this.#ready.reject(err);
    }
    for (const waiter of this.#replies.values()) waiter.reject(err);
    this.#replies.clear();
  }

  #receive(reply: HotkeyReply): void {
    if (reply.type === "ready") {
      this.#thread = reply.id;
      this.#readySettled = true;
      this.#ready.resolve();
      if (this.#stopping && this.#thread !== 0) {
        PostThreadMessageW(this.#thread, WM_QUIT, 0n, 0n);
      }
    } else if (reply.type === "pressed") {
      this.handlers.get(reply.id)?.();
    } else if (reply.type === "failed") {
      this.#fail(new PlatformError("INTERNAL", new Error("GetMessageW failed: error " + String(reply.error))));
    } else {
      const answer = this.#replies.get(reply.id);
      this.#replies.delete(reply.id);
      answer?.resolve(reply);
    }
  }

  allocId(): number {
    for (let tries = 0; tries < 0xbfff; tries++) {
      const id = nextId;
      nextId = nextId >= 0xbfff ? 1 : nextId + 1;
      if (!this.handlers.has(id) && !this.#replies.has(id)) return id;
    }
    throw new PlatformError("SYSTEM_POLICY", new Error("no free Win32 hotkey IDs remain"));
  }

  async request(message: number, id: number, lParam: number): Promise<HotkeyReply> {
    if (this.#dead !== null) throw this.#dead;
    if (this.#stopping) throw new PlatformError("INTERNAL", new Error("the hotkey thread is stopping"));
    await this.#ready.promise;
    if (this.#dead !== null) throw this.#dead;
    if (this.#stopping) throw new PlatformError("INTERNAL", new Error("the hotkey thread is stopping"));
    const reply = new Promise<HotkeyReply>((resolve, reject) => { this.#replies.set(id, { resolve, reject }); });
    if (PostThreadMessageW(this.#thread, message, BigInt(id), BigInt(lParam)) === 0) {
      this.#replies.delete(id);
      throw new PlatformError("INTERNAL", new Error("PostThreadMessageW to the hotkey thread failed"));
    }
    return reply;
  }

  /** Ends the thread once nothing is registered (WM_QUIT). */
  stopIfIdle(): void {
    if (this.#dead !== null || this.#stopping || this.handlers.size !== 0 || this.#replies.size !== 0) return;
    if (current === this) current = null;
    this.#stopping = true;
    if (this.#thread !== 0) {
      PostThreadMessageW(this.#thread, WM_QUIT, 0n, 0n);
    }
  }
}

let current: HotkeyThread | null = null;
let nextId = 1;

function ended(signal: AbortSignal): Feed<string> {
  const end = Promise.withResolvers<void>();
  const close = async (): Promise<void> => { end.resolve(); };
  if (signal.aborted) end.resolve();
  else signal.addEventListener("abort", () => { end.resolve(); }, { once: true });
  return {
    close, [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<string>> { await end.promise; return { done: true, value: undefined }; },
        async return(): Promise<IteratorResult<string>> { await close(); return { done: true, value: undefined }; },
      };
    },
  };
}

export async function registerShortcut(
  accelerator: string, handler: () => void, options: Contract.ShortcutOptions = {},
): Promise<Contract.ShortcutRegistration> {
  const scope = options.scope ?? "app";
  if (scope === "app") return registerAppShortcut(accelerator, handler, options);
  if (scope !== "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", `unknown shortcut scope "${String(scope)}"`);
  }
  const hotkey = parseAccelerator(accelerator);
  const thread = current ??= new HotkeyThread();
  const id = thread.allocId();
  thread.handlers.set(id, handler);
  let reply: HotkeyReply;
  try {
    reply = await thread.request(WM_LITH_REGISTER, id, hotkey.modifiers | (hotkey.vk << 16));
  } catch (err) {
    thread.handlers.delete(id);
    thread.stopIfIdle();
    throw err;
  }
  if (reply.error !== 0) {
    thread.handlers.delete(id);
    thread.stopIfIdle();
    const cause = new Error("RegisterHotKey(" + hotkey.accelerator + ") failed: Win32 error " + String(reply.error));
    throw new PlatformError(reply.error === ERROR_HOTKEY_ALREADY_REGISTERED ? "SYSTEM_POLICY" : "INTERNAL", cause);
  }
  const lifetime = new AbortController();
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => closing ??= (async () => {
    lifetime.abort();
    thread.handlers.delete(id);
    await thread.request(WM_LITH_UNREGISTER, id, 0);
    thread.stopIfIdle();
  })();
  return {
    effectiveAccelerator: hotkey.accelerator,
    changes: () => ended(lifetime.signal),
    close, [Symbol.asyncDispose]: close,
  };
}
registerShortcut satisfies typeof Contract.registerShortcut;
