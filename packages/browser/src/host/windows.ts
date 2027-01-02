// Windows: no in-app browser page exists, so open opens the system browser when the caller allows the
// "external" fallback (UNSUPPORTED_OS otherwise, as on the Web); signIn is the loopback redirect (loopback.ts)
// with the system browser. The browser is started by shell32 ShellExecuteW, bound by ../gen/windows.gen.ts
// (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots).
import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported } from "@lapisui/capability-types";
import { wide } from "@typelith/bindgen-windows/win32";
import { windowClosing } from "@lapisui/core/window-runtime";
import { ShellExecuteW } from "../gen/windows.gen.js";
import { loopbackAuthSession } from "./loopback.js";

const SW_SHOWNORMAL = 1;

/** ShellExecuteW("open") of an http(s) URL: true when a handler took it (the HINSTANCE result is > 32). */
function openExternal(url: string): boolean {
  return ShellExecuteW(0n, wide("open"), wide(url), 0n, 0n, SW_SHOWNORMAL) > 32n;
}

export async function open(url: string, opts?: Contract.BrowserOptions): Promise<"in-app" | "external"> {
  if (opts?.fallback !== "external") unsupported();
  if (!URL.canParse(url)) throw new PlatformError("UNSUPPORTED_OPTION");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new PlatformError("UNSUPPORTED_OPTION");
  if (!openExternal(parsed.href)) throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("no browser handles " + parsed.protocol + " URLs"));
  return "external";
}
open satisfies typeof Contract.open;

export async function signIn(opts: Contract.AuthSessionOptions): Promise<string | null> {
  // closing the window that asked ends the wait, as on Linux
  const closing = windowClosing();
  if (!closing) return loopbackAuthSession(opts, openExternal);
  const signal = opts.signal ? AbortSignal.any([closing, opts.signal]) : closing;
  return loopbackAuthSession({ ...opts, signal }, openExternal);
}
signIn satisfies typeof Contract.signIn;
