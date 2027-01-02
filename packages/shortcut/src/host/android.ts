// Android: @lapisui/shortcut over `jni` of `lith:ffi`.
// Pushes the active shortcut table to LapisActivity (Java matches keys synchronously on the UI thread without waiting for TS,
// notifying hits with timeout: 0; only Meta+/ onProvideKeyboardShortcuts waits). Rejects scope: "global" with UNSUPPORTED_OPTION.
import type { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  ArrayList, KeyboardShortcutGroup, KeyboardShortcutInfo, LapisActivity,
  LapisActivity_ShortcutListener, LapisActivity_ShortcutProvider, type List,
} from "../gen/android.gen.js";
import { META_ALT_ON, META_CTRL_ON, META_META_ON, META_SHIFT_ON, parseAndroidAccelerator } from "./android-map.js";
import { Channel } from "./changes.js";

const MODIFIER_MASK = META_CTRL_ON | META_ALT_ON | META_SHIFT_ON | META_META_ON;
interface Entry { readonly keyCode: number; readonly metaState: number; readonly label: string; readonly allowInTextInput: boolean; readonly presses: Channel<void> }

let nextId = 1;
let owner = 0;
const entries = new Map<number, Entry>();
let listener: jni.Implementation<"lith.lapis.LapisActivity$ShortcutListener"> | undefined;
let provider: jni.Implementation<"lith.lapis.LapisActivity$ShortcutProvider"> | undefined;
let sync: Promise<void> = Promise.resolve();

function packTable(): Int32Array {
  const table = new Int32Array(entries.size * 4);
  let i = 0;
  for (const [id, e] of entries) {
    table[i++] = id;
    table[i++] = e.keyCode;
    table[i++] = e.metaState;
    table[i++] = e.allowInTextInput ? 1 : 0;
  }
  return table;
}

function onProvideKeyboardShortcuts(data: List | null): void {
  using _d = data;
  if (data === null || entries.size === 0) return;
  using items = ArrayList.create();
  for (const e of entries.values()) {
    using info = KeyboardShortcutInfo.create(e.label, e.keyCode, e.metaState);
    items.add(info);
  }
  using group = KeyboardShortcutGroup.create("App Shortcuts", items);
  data.add(group);
}

/** Pushes the table to LapisActivity on the UI thread; installs callbacks with timeout: 0 on hits, clears when empty. */
function syncShortcuts(): Promise<void> {
  const next = sync.then(async () => {
    try {
      if (entries.size > 0) {
        if (listener === undefined) {
          // timeout: 0 so LapisActivity.dispatchKeyEvent never blocks the UI thread on TS.
          listener = LapisActivity_ShortcutListener.implement({ onShortcut(id) { entries.get(id)?.presses.push(undefined); } }, 0).ref();
          provider = LapisActivity_ShortcutProvider.implement({ onProvideKeyboardShortcuts });
        }
        owner = await LapisActivity.setShortcuts(owner, packTable(), listener, provider ?? null);
      } else if (listener !== undefined || provider !== undefined) {
        const l = listener, p = provider;
        listener = undefined;
        provider = undefined;
        try { owner = await LapisActivity.setShortcuts(owner, new Int32Array(0), null, null); }
        finally { l?.close(); p?.close(); }
      }
    } catch (e) { throw javaError(e); }
  });
  sync = next.catch(() => {});
  return next;
}

class AndroidShortcut implements Contract.Shortcut {
  readonly accelerator: string;
  readonly #presses: Channel<void>;
  readonly #changes = new Channel<string>();
  #id: number;
  constructor(id: number, accelerator: string, presses: Channel<void>) {
    this.#id = id;
    this.accelerator = accelerator;
    this.#presses = presses;
  }
  presses(opts?: { signal?: AbortSignal }): Feed<void> { return this.#presses.feed(opts); }
  changes(opts?: { signal?: AbortSignal }): Feed<string> { return this.#changes.feed(opts); }
  async close(): Promise<void> {
    if (this.#id <= 0) return;
    entries.delete(this.#id);
    this.#id = 0;
    this.#presses.end();
    this.#changes.end();
    await syncShortcuts();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const open: typeof Contract.open = async (accelerator, options = {}) => {
  if (options.scope === "global") throw new PlatformError("UNSUPPORTED_OPTION", "Android does not support global system-wide shortcuts");
  const { keyCode, metaState } = parseAndroidAccelerator(accelerator);
  const id = nextId++;
  const presses = new Channel<void>();
  entries.set(id, { keyCode, metaState: metaState & MODIFIER_MASK, label: options.title ?? accelerator, allowInTextInput: options.allowInTextInput === true, presses });
  try { await syncShortcuts(); } catch (e) { entries.delete(id); throw e; }
  return new AndroidShortcut(id, accelerator, presses);
};
