// Window-local ("app") shortcuts: subscribes to Lapis's narrow internal window-key hook (`@lapisui/core/window-runtime`),
// which is fed from lapis-host's key event path while the app window is focused (ignoring CapsLock / NumLock, skipping IME
// composition and key repeats, and respecting `allowInTextInput` and `defaultPrevented`).
import type * as Contract from "../contract.d.ts";
import { subscribeWindowKeys, type WindowKeyEvent } from "@lapisui/core/window-runtime";
import { type Accelerator, canonicalKey, keysymOf, normalize, parseAccelerator } from "#shortcut/accel";
import { Channel } from "#shortcut/changes";

export { canonicalKey };

/** True when `event` matches `a` under the app-shortcut rules: keydown, not prevented/composing/repeat, exact modifiers, text-input guard. */
export function matchesAppShortcut(event: WindowKeyEvent, a: Accelerator, allowInTextInput: boolean): boolean {
  if (event.type !== "keydown") return false;
  if (event.defaultPrevented || event.isComposing || event.repeat) return false;
  if (event.ctrlKey !== a.ctrl || event.altKey !== a.alt || event.shiftKey !== a.shift || event.metaKey !== a.meta) return false;
  if (canonicalKey(event.key) !== canonicalKey(a.key)) return false;
  if (!allowInTextInput && event.inTextInput) return false;
  return true;
}

export async function openAppShortcut(
  accelerator: string,
  options?: Contract.ShortcutOptions,
): Promise<Contract.Shortcut> {
  const a = parseAccelerator(accelerator);
  // Validate the key against the same supported key set as global shortcuts.
  keysymOf(a.key);
  const allowInTextInput = options?.allowInTextInput === true;
  const presses = new Channel<void>();
  const changes = new Channel<string>();
  let closed = false;
  const unsubscribe = subscribeWindowKeys((event) => {
    if (!matchesAppShortcut(event, a, allowInTextInput)) return;
    event.preventDefault();
    presses.push(undefined);
  });
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    unsubscribe();
    presses.end();
    changes.end();
  }
  return {
    accelerator: normalize(a),
    presses: opts => presses.feed(opts),
    changes: opts => changes.feed(opts),
    close,
    [Symbol.asyncDispose]: close,
  };
}
