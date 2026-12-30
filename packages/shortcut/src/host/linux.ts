// Linux shortcuts:
// - scope "app" (default): window-local shortcuts via Lapis's narrow internal window-key hook (./app.ts -> @lapisui/core/window-runtime).
// - scope "global": in a Wayland session org.freedesktop.portal.GlobalShortcuts (./portal.ts); in an X11 session XGrabKey on
//   the root window, CapsLock / NumLock combinations included (./x11.ts). A system with neither is UNSUPPORTED_OS.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import * as process from "lith:process";
import { type Accelerator, keysymOf, normalize, parseAccelerator } from "./accel.js";
import { registerAppShortcut } from "./app.js";
import { Changes } from "./changes.js";
import { portalHasGlobalShortcuts, registerPortal } from "./portal.js";
import { CONTROL, LOCKS, LOCK_BITS, MOD1, MOD4, SHIFT, X11, X11Error, displaySocket } from "./x11.js";

interface Grab {
  readonly keycode: number;
  readonly modifiers: number;
  readonly handler: () => void;
  readonly changes: Changes;
}

const grabs: Grab[] = [];
/** Registrations under way: they use the connection too. */
let pending = 0;
let shared: Promise<X11> | undefined;

function connection(display: { path: string; number: string }): Promise<X11> {
  shared ??= X11.connect(display).then(x => {
    x.onKey = press => {
      const state = press.state & 0xff & ~LOCK_BITS;
      for (const g of grabs.slice()) {
        if (g.keycode !== press.keycode || g.modifiers !== state) continue;
        try { g.handler(); } catch (e) { console.error("shortcut handler failed:", e); }
      }
    };
    x.onDead = () => {
      shared = undefined;
      for (const g of grabs.splice(0)) g.changes.end();
    };
    return x;
  }, (error: unknown) => {
    shared = undefined;
    throw new PlatformError("UNSUPPORTED_OS", error);
  });
  return shared;
}

function modifiersOf(a: Accelerator): number {
  return (a.shift ? SHIFT : 0) | (a.ctrl ? CONTROL : 0) | (a.alt ? MOD1 : 0) | (a.meta ? MOD4 : 0);
}

async function registerX11(a: Accelerator, handler: () => void, display: { path: string; number: string }): Promise<Contract.ShortcutRegistration> {
  const current = connection(display);
  const x = await current;
  // the connection closes with its last user; one that died has been dropped already
  const release = (): void => {
    if (pending === 0 && grabs.length === 0 && shared === current) {
      shared = undefined;
      x.close();
    }
  };
  pending++;
  try {
    const found = await x.keycodeOf(keysymOf(a.key));
    if (found === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `the keyboard has no key "${a.key}"`);
    const { keycode, shifted } = found;
    const modifiers = modifiersOf(a) | (shifted ? SHIFT : 0);
    if (grabs.some(g => g.keycode === keycode && g.modifiers === modifiers)) {
      throw new PlatformError("SYSTEM_POLICY", `${normalize(a)} is already registered by this program`);
    }
    // taken before the server answers: the server refuses no client a second grab of its own
    const grab: Grab = { keycode, modifiers, handler, changes: new Changes() };
    grabs.push(grab);
    const ungrab = (): boolean => {
      const at = grabs.indexOf(grab);
      if (at < 0) return false;
      grabs.splice(at, 1);
      for (const lock of LOCKS) x.ungrab(keycode, modifiers | lock);
      return true;
    };
    const seqs = LOCKS.map(lock => x.grab(keycode, modifiers | lock));
    try {
      await x.sync();
    } catch (error) {
      ungrab();
      throw new PlatformError("UNSUPPORTED_OS", error);
    }
    const refused = seqs.map(s => x.errorOf(s)).find(code => code !== undefined);
    if (refused !== undefined) {
      ungrab();
      // BadAccess (10): another client holds the key combination
      throw new PlatformError("SYSTEM_POLICY", new X11Error(refused, `${normalize(a)} cannot be grabbed (X error ${refused}: another client has it)`));
    }
    const close = async (): Promise<void> => {
      if (!ungrab()) return;
      grab.changes.end();
      release();
    };
    return { effectiveAccelerator: normalize(a), changes: () => grab.changes, close, [Symbol.asyncDispose]: close };
  } catch (error) {
    throw error instanceof PlatformError ? error : new PlatformError("UNSUPPORTED_OS", error);
  } finally {
    pending--;
    release();
  }
}

export const registerShortcut: typeof Contract.registerShortcut = async (accelerator, handler, options) => {
  const scope = options?.scope ?? "app";
  if (scope === "app") return registerAppShortcut(accelerator, handler, options);
  if (scope !== "global") {
    throw new PlatformError("UNSUPPORTED_OPTION", `unknown shortcut scope "${String(scope)}"`);
  }
  const a = parseAccelerator(accelerator);
  keysymOf(a.key);
  const wayland = process.env["WAYLAND_DISPLAY"];
  if (wayland !== undefined && wayland !== "") {
    const window = currentLifecycle();
    const signal = window?.mounted ? window.closing : undefined;
    if (!(await portalHasGlobalShortcuts())) {
      throw new PlatformError("UNSUPPORTED_OS", "the portal has no GlobalShortcuts interface (the compositor's backend does not implement it)");
    }
    return registerPortal(a, handler, options?.title, signal);
  }
  const display = displaySocket(process.env["DISPLAY"]);
  if (display === undefined) throw new PlatformError("UNSUPPORTED_OS", "no local X11 display and no Wayland session");
  return registerX11(a, handler, display);
};
