import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported } from "@lapisui/capability-types";
import { canonicalKey } from "./accel.js";
import { Channel } from "./changes.js";

function editable(event: KeyboardEvent): boolean {
  return event.composedPath().some(node => node instanceof HTMLElement &&
    (node.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName)));
}

export async function open(
  accelerator: string, options: Contract.ShortcutOptions = {},
): Promise<Contract.Shortcut> {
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
  const presses = new Channel<void>();
  const changes = new Channel<string>();
  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat ||
        event.ctrlKey !== parts.includes("ctrl") || event.altKey !== parts.includes("alt") ||
        event.shiftKey !== parts.includes("shift") || event.metaKey !== parts.includes("meta") ||
        canonicalKey(event.key) !== canonicalKey(key!)) return;
    if (!options.allowInTextInput && editable(event)) return;
    event.preventDefault();
    presses.push(undefined);
  }
  target.addEventListener("keydown", onKey, { signal: lifetime.signal });
  async function close() {
    lifetime.abort();
    presses.end();
    changes.end();
  }
  return {
    accelerator,
    presses: opts => presses.feed(opts),
    // A browser tells of no remapping: a watcher waits until it or the registration is closed.
    changes: opts => changes.feed(opts),
    close, [Symbol.asyncDispose]: close,
  };
}

open satisfies typeof Contract.open;
