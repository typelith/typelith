// Wayland: org.freedesktop.portal.GlobalShortcuts: CreateSession, BindShortcuts, the Activated signal. The user (the
// compositor's portal backend) decides the trigger, so the effective accelerator is what BindShortcuts reports back. Proxies
// from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/*.xml).
import type * as Contract from "../contract.d.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { DBusTransport, dbusServiceAbsent, platformCode } from "@typelith/bindgen-dbus";
import { createPortalRequest } from "@typelith/bindgen-dbus/portal";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { GlobalShortcuts, Request, Session, installTransport, type DBusValue } from "../gen/linux.gen.js";
import { type Accelerator, normalize, triggerOf } from "./accel.js";
import { Changes } from "./changes.js";

const PORTAL = "org.freedesktop.portal.Desktop";
const PATH = "/org/freedesktop/portal/desktop";
const BUS = { kind: "session" } as const;

const transport = new DBusTransport({ "shortcuts:Request.dbusClose": { ...DBUS_MEMBERS["shortcuts:Request.dbusClose"]!, noReply: true } }, DBUS_MEMBERS);
installTransport(transport);
const portalRequest = createPortalRequest(transport, (bus, name, path) => Request.proxy(bus, name, path), fail);

const str = (value: string): DBusValue => ({ kind: "string", value });
let counter = 0;
const token = (): string => `lapis${++counter}x${Math.floor(Math.random() * 1e9)}`;

function fail(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  if (dbusServiceAbsent(error)) return new PlatformError("UNSUPPORTED_OS", error);
  const code = platformCode(error);
  return new PlatformError(code === null ? "INTERNAL" : code as PlatformErrorCode, error);
}

/** The portal's frontend with a GlobalShortcuts backend: its `version` property exists (it does not on a portal without one). */
export async function portalHasGlobalShortcuts(): Promise<boolean> {
  try {
    await GlobalShortcuts.proxy(BUS, PORTAL, PATH).getVersion();
    return true;
  } catch {
    return false;
  }
}

async function requested(signal: AbortSignal | undefined, make: (options: Map<string, DBusValue>) => Promise<string>): Promise<ReadonlyMap<string, DBusValue>> {
  const { code, results } = await portalRequest(make, { signal });
  if (code === 1) throw new PlatformError("USER_CANCELLED");
  if (code !== 0) throw new PlatformError("INTERNAL", `the portal ended the request with ${code}`);
  return results;
}

function textOf(v: DBusValue | undefined): string | undefined {
  return v !== undefined && (v.kind === "string" || v.kind === "objectPath") ? v.value : undefined;
}

/** The trigger text of the first bound shortcut in a BindShortcuts result (`shortcuts`: a(sa{sv})), if the portal says one. */
function triggerDescription(results: ReadonlyMap<string, DBusValue>): string | undefined {
  const list = results.get("shortcuts");
  if (list === undefined || list.kind !== "array") return undefined;
  const first = list.items[0];
  if (first === undefined || first.kind !== "struct") return undefined;
  const props = first.fields[1];
  if (props === undefined || props.kind !== "dict") return undefined;
  for (const e of props.entries) if (textOf(e.key) === "trigger_description") return textOf(e.value);
  return undefined;
}

export async function registerPortal(accelerator: Accelerator, handler: () => void, title: string | undefined, signal?: AbortSignal): Promise<Contract.ShortcutRegistration> {
  try {
    const portal = GlobalShortcuts.proxy(BUS, PORTAL, PATH);
    const created = await requested(signal, options => {
      options.set("session_handle_token", str(token()));
      return portal.createSession(options);
    });
    const session = textOf(created.get("session_handle"));
    if (session === undefined) throw new PlatformError("INTERNAL", "the portal made no session");
    const id = "lapis-" + normalize(accelerator);
    const changes = new Changes();
    const activated = await portal.onActivated((s, shortcut) => { if (s === session && shortcut === id) handler(); });
    const changed = await portal.onShortcutsChanged((s, shortcuts) => {
      if (s !== session) return;
      const d = shortcuts[0]?.f1.get("trigger_description");
      const text = textOf(d);
      if (text !== undefined) changes.push(text);
    });
    let effective = normalize(accelerator);
    try {
      const bound = await requested(signal, options => portal.bindShortcuts(session, [{
        f0: id, f1: new Map([["description", str(title ?? id)], ["preferred_trigger", str(triggerOf(accelerator))]]),
      }], "", options));
      effective = triggerDescription(bound) ?? effective;
    } catch (error) {
      await activated.close();
      await changed.close();
      await Session.proxy(BUS, PORTAL, session).dbusClose().catch(() => undefined);
      throw error;
    }
    async function close(): Promise<void> {
      changes.end();
      await activated.close();
      await changed.close();
      await Session.proxy(BUS, PORTAL, session!).dbusClose().catch(() => undefined);
    }
    return { effectiveAccelerator: effective, changes: () => changes, close, [Symbol.asyncDispose]: close };
  } catch (error) {
    throw fail(error);
  }
}
