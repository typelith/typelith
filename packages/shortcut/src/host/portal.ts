// Wayland: org.freedesktop.portal.GlobalShortcuts: CreateSession, BindShortcuts, the Activated signal. The user (the
// compositor's portal backend) decides the trigger, so the effective accelerator is what BindShortcuts reports back. Classes
// from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/*.xml).
import type * as Contract from "../contract.d.ts";
import { dbus } from "lith:ffi";
import { PlatformError } from "@lapisui/capability-types";
import { listen, sessionBus } from "@typelith/bindgen-dbus/bus";
import { UNKNOWN_IS_FAULT, busError } from "@typelith/bindgen-dbus/errors";
import { PORTAL, PORTAL_PATH, portalRequest } from "@typelith/bindgen-dbus/portal";
import { GlobalShortcuts, Session } from "../gen/linux.gen.js";
import { type Accelerator, normalize, triggerOf } from "./accel.js";
import { Channel } from "./changes.js";

const str = (value: string): dbus.Variant => dbus.variant("s", value);
let counter = 0;
const token = (): string => `lapis${++counter}x${Math.floor(Math.random() * 1e9)}`;

const fail = (error: unknown): PlatformError => busError(error, UNKNOWN_IS_FAULT);

/** The portal's frontend with a GlobalShortcuts backend: its `version` property exists (it does not on a portal without one). */
export async function portalHasGlobalShortcuts(): Promise<boolean> {
  try {
    await new GlobalShortcuts(await sessionBus(), PORTAL, PORTAL_PATH).getVersion();
    return true;
  } catch {
    return false;
  }
}

async function requested(
  signal: AbortSignal | undefined,
  make: (bus: dbus.Bus, options: Map<string, dbus.Variant>) => Promise<string>,
): Promise<ReadonlyMap<string, dbus.Variant>> {
  const { code, results } = await portalRequest(make, { signal, mapError: fail });
  if (code === 1) throw new PlatformError("USER_CANCELLED");
  if (code !== 0) throw new PlatformError("INTERNAL", `the portal ended the request with ${code}`);
  return results;
}

function textOf(v: dbus.Variant | undefined): string | undefined {
  if (v === undefined) return undefined;
  return v.signature === "s" ? v.get("s") : v.signature === "o" ? v.get("o") : undefined;
}

/** The trigger text of the first bound shortcut in a BindShortcuts result (`shortcuts`: a(sa{sv})), if the portal says one. */
function triggerDescription(results: ReadonlyMap<string, dbus.Variant>): string | undefined {
  const list = results.get("shortcuts");
  if (list === undefined || list.signature !== "a(sa{sv})") return undefined;
  return textOf(list.get("a(sa{sv})")[0]?.[1].get("trigger_description"));
}

export async function openPortal(accelerator: Accelerator, title: string | undefined, signal?: AbortSignal): Promise<Contract.Shortcut> {
  try {
    let bus: dbus.Bus | undefined;
    let portal: GlobalShortcuts | undefined;
    const created = await requested(signal, (b, options) => {
      bus = b;
      portal = new GlobalShortcuts(b, PORTAL, PORTAL_PATH);
      options.set("session_handle_token", str(token()));
      return portal.createSession(options);
    });
    const session = textOf(created.get("session_handle"));
    if (bus === undefined || portal === undefined || session === undefined) throw new PlatformError("INTERNAL", "the portal made no session");
    const activeBus = bus;
    const activePortal = portal;
    const activeSession = session;
    const id = "lapis-" + normalize(accelerator);
    const presses = new Channel<void>();
    const changes = new Channel<string>();
    const stop = new AbortController();
    let effective = normalize(accelerator);
    void listen(activePortal.onActivated({ signal: stop.signal }), ([s, shortcut]) => {
      if (s === activeSession && shortcut === id) presses.push(undefined);
    });
    void listen(activePortal.onShortcutsChanged({ signal: stop.signal }), ([s, shortcuts]) => {
      if (s !== activeSession) return;
      const text = textOf(shortcuts[0]?.[1].get("trigger_description"));
      if (text !== undefined) {
        effective = text;
        changes.push(text);
      }
    });
    try {
      const bound = await requested(signal, (_b, options) => activePortal.bindShortcuts(activeSession, [[
        id, new Map([["description", str(title ?? id)], ["preferred_trigger", str(triggerOf(accelerator))]]),
      ]], "", options));
      effective = triggerDescription(bound) ?? effective;
    } catch (error) {
      stop.abort();
      await new Session(activeBus, PORTAL, activeSession).close().catch(() => undefined);
      throw error;
    }
    async function close(): Promise<void> {
      presses.end();
      changes.end();
      stop.abort();
      await new Session(activeBus, PORTAL, activeSession).close().catch(() => undefined);
    }
    return {
      get accelerator() { return effective; },
      presses: opts => presses.feed(opts),
      changes: opts => changes.feed(opts),
      close,
      [Symbol.asyncDispose]: close,
    };
  } catch (error) {
    throw fail(error);
  }
}
