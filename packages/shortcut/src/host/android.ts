// Android: @lapisui/shortcut over LapisShortcuts.
// Registers app-scoped shortcuts for LapisActivity.dispatchKeyEvent and onProvideKeyboardShortcuts (Meta+/ panel).
// Rejects scope: "global" with UNSUPPORTED_OPTION.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { createAndroidBinding } from "@typelith/bindgen-android";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { LapisShortcuts, installTransport } from "../gen/android.gen.js";
import { parseAndroidAccelerator } from "./android-map.js";

const ensureTransport = createAndroidBinding(JNI_TABLE, installTransport);

class AndroidShortcutRegistration implements Contract.ShortcutRegistration {
  readonly effectiveAccelerator: string;
  readonly #controller = new AbortController();
  #id: number;

  constructor(id: number, accelerator: string) {
    this.#id = id;
    this.effectiveAccelerator = accelerator;
  }

  changes(): Feed<string> {
    const signal = this.#controller.signal;
    const feed = queuedFeed<string>(() => { signal.removeEventListener("abort", finish); });
    const finish = (): void => feed.end();
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
    return feed;
  }

  async close(): Promise<void> {
    if (this.#id <= 0) return;
    const id = this.#id;
    this.#id = 0;
    LapisShortcuts.unregister(id);
    this.#controller.abort();
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const registerShortcut: typeof Contract.registerShortcut = async (accelerator, handler, options = {}) => {
  if (options.scope === "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", "Android does not support global system-wide shortcuts");
  }
  const { keyCode, metaState } = parseAndroidAccelerator(accelerator);
  ensureTransport();
  const label = options.title ?? accelerator;
  const allowInTextInput = options.allowInTextInput === true;
  const id = LapisShortcuts.register(keyCode, metaState, label, allowInTextInput, () => {
    handler();
  });
  if (id <= 0) throw new PlatformError("INTERNAL", "failed to register Android shortcut");
  return new AndroidShortcutRegistration(id, accelerator);
};
