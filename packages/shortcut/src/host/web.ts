import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, type Feed } from "@lapisui/capability-types";
import { canonicalKey } from "./accel.js";

// Web has no system remapping notifications. A watcher remains pending until
// its own lease or its registration is closed.
function changes(signal: AbortSignal): Feed<string> {
  const end = Promise.withResolvers<void>();
  async function close() {
    signal.removeEventListener("abort", close);
    end.resolve();
  }
  if (signal.aborted) end.resolve();
  else signal.addEventListener("abort", close, { once: true });
  return {
    close, [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]() {
      return {
        async next() { await end.promise; return { done: true, value: undefined }; },
        async return() { await close(); return { done: true, value: undefined }; },
      };
    },
  };
}

function editable(event: KeyboardEvent): boolean {
  return event.composedPath().some(node => node instanceof HTMLElement &&
    (node.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName)));
}

export async function registerShortcut(
  accelerator: string, handler: () => void, options: Contract.ShortcutOptions = {},
): Promise<Contract.ShortcutRegistration> {
  if (options.scope === "global") throw new PlatformError("UNSUPPORTED_OPTION");
  const target = globalThis.window;
  if (!target?.addEventListener) unsupported();
  // "+" itself is a key: "Ctrl++"
  const parts = (accelerator.endsWith("++") ? [...accelerator.slice(0, -2).split("+"), "+"] : accelerator.split("+"))
    .map(part => part.trim().toLowerCase());
  const key = parts.pop();
  const modifiers = ["ctrl", "alt", "shift", "meta"];
  if (!key || modifiers.includes(key) || new Set(parts).size !== parts.length ||
      parts.some(part => !modifiers.includes(part))) throw new PlatformError("UNSUPPORTED_OPTION");

  const lifetime = new AbortController();
  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat ||
        event.ctrlKey !== parts.includes("ctrl") || event.altKey !== parts.includes("alt") ||
        event.shiftKey !== parts.includes("shift") || event.metaKey !== parts.includes("meta") ||
        canonicalKey(event.key) !== canonicalKey(key!)) return;
    if (!options.allowInTextInput && editable(event)) return;
    event.preventDefault();
    handler();
  }
  target.addEventListener("keydown", onKey, { signal: lifetime.signal });
  async function close() { lifetime.abort(); }
  return {
    effectiveAccelerator: accelerator,
    changes: () => changes(lifetime.signal),
    close, [Symbol.asyncDispose]: close,
  };
}

registerShortcut satisfies typeof Contract.registerShortcut;
