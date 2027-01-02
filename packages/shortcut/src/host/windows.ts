// Windows shortcuts:
// - scope "app" (default): window-local shortcuts via Lapis's narrow internal window-key hook (./app.ts -> @lapisui/core/window-runtime).
// - scope "global": user32 RegisterHotKey / UnregisterHotKey (zero permissions, no keyboard hook), bound by ../gen/windows.gen.ts
//   (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots). The registrations live on one
//   hotkey thread (windows-hotkey-thread.ts, a lith:worker blocked in GetMessageW) that is started by the first registration and
//   ends with the last; while any registration is open the process stays alive. Windows never remaps a registered hotkey, so
//   `changes()` yields nothing and ends on close. A chord another program already holds is SYSTEM_POLICY
//   (ERROR_HOTKEY_ALREADY_REGISTERED).
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Worker } from "lith:worker";
import { PostThreadMessageW } from "../gen/windows.gen.js";
import { openAppShortcut } from "./app.js";
import { Channel } from "./changes.js";
import { parseAccelerator } from "./windows-accelerator.js";
import { WM_LITH_REGISTER, WM_LITH_UNREGISTER, WM_QUIT, type HotkeyReply } from "./windows-hotkey-protocol.js";

const ERROR_HOTKEY_ALREADY_REGISTERED = 1409;

interface HotkeyEntry {
  readonly presses: Channel<void>;
  readonly changes: Channel<string>;
}

class HotkeyThread {
  readonly #worker: Worker;
  #thread = 0;
  #stopping = false;
  readonly #ready = Promise.withResolvers<void>();
  #readySettled = false;
  #dead: PlatformError | null = null;
  readonly #replies = new Map<number, { resolve: (reply: HotkeyReply) => void; reject: (err: unknown) => void }>();
  readonly entries = new Map<number, HotkeyEntry>();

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
    for (const entry of this.entries.values()) {
      entry.presses.end();
      entry.changes.end();
    }
    this.entries.clear();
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
      this.entries.get(reply.id)?.presses.push(undefined);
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
      if (!this.entries.has(id) && !this.#replies.has(id)) return id;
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
    if (this.#dead !== null || this.#stopping || this.entries.size !== 0 || this.#replies.size !== 0) return;
    if (current === this) current = null;
    this.#stopping = true;
    if (this.#thread !== 0) {
      PostThreadMessageW(this.#thread, WM_QUIT, 0n, 0n);
    }
  }
}

let current: HotkeyThread | null = null;
let nextId = 1;

export async function open(
  accelerator: string, options: Contract.ShortcutOptions = {},
): Promise<Contract.Shortcut> {
  const scope = options.scope ?? "app";
  if (scope === "app") return openAppShortcut(accelerator, options);
  if (scope !== "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", `unknown shortcut scope "${String(scope)}"`);
  }
  const hotkey = parseAccelerator(accelerator);
  const thread = current ??= new HotkeyThread();
  const id = thread.allocId();
  const entry: HotkeyEntry = { presses: new Channel<void>(), changes: new Channel<string>() };
  thread.entries.set(id, entry);
  let reply: HotkeyReply;
  try {
    reply = await thread.request(WM_LITH_REGISTER, id, hotkey.modifiers | (hotkey.vk << 16));
  } catch (err) {
    thread.entries.delete(id);
    thread.stopIfIdle();
    throw err;
  }
  if (reply.error !== 0) {
    thread.entries.delete(id);
    thread.stopIfIdle();
    const cause = new Error("RegisterHotKey(" + hotkey.accelerator + ") failed: Win32 error " + String(reply.error));
    throw new PlatformError(reply.error === ERROR_HOTKEY_ALREADY_REGISTERED ? "SYSTEM_POLICY" : "INTERNAL", cause);
  }
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => closing ??= (async () => {
    entry.presses.end();
    entry.changes.end();
    thread.entries.delete(id);
    await thread.request(WM_LITH_UNREGISTER, id, 0);
    thread.stopIfIdle();
  })();
  return {
    accelerator: hotkey.accelerator,
    presses: opts => entry.presses.feed(opts),
    changes: opts => entry.changes.feed(opts),
    close, [Symbol.asyncDispose]: close,
  };
}
open satisfies typeof Contract.open;
