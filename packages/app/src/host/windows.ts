// Windows, bound by ../gen/windows.gen.ts (`lith bindgen winmd` of Windows.Win32.winmd, roots in
// ../../bindgen/windows/win32.roots):
// - info(): packaged ("msix", id = the package family name) when GetCurrentPackageFamilyName succeeds, else "bare" / null.
// - dirs(): SHGetKnownFolderPath — data = RoamingAppData\<name>, cache = LocalAppData\<name>\Cache, temp =
//   GetTempPathW()\<name>, <name> = the package family name or the executable's name. Not created here.
// - openUrl(): ShellExecuteW("open") of an absolute URL; false when no handler is registered for its scheme. Which
//   URLs are refused: ./open-url.ts (a file or a bare path could start a program; use revealFile).
// - autostart.get() / autostart.set(): HKCU\Software\Microsoft\Windows\CurrentVersion\Run, value <name> =
//   "<exe>" args…; a value the user turned off in Task Manager / Settings (StartupApproved\Run, first byte odd) is
//   disabled, and autostart.set(true) is SYSTEM_POLICY: it never overrides that choice.
// - openSettings(): desktop has no per-app settings page: UNSUPPORTED_OS.
// Single instance, launches, revealFile, locale and setBadge are in ./windows-extra.ts; alert/confirm are in ./dialog/windows.ts.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { executableName, fromWide, lastError, readWide, readPointer, wide } from "@typelith/bindgen-windows/win32";
import {
  CoTaskMemFree, FOLDERID_LocalAppData, FOLDERID_RoamingAppData, GetCurrentPackageFamilyName, GetModuleFileNameW,
  GetTempPathW, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, SHGetKnownFolderPath, ShellExecuteW,
} from "../gen/windows.gen.js";
import { checkUrl } from "./open-url.js";
import {
  launches, locale, makeSingleInstance, revealFile, setBadge, watchLocale,
} from "./windows-extra.js";

export { launches, locale, revealFile, setBadge, watchLocale };

export const singleInstance: typeof Contract.singleInstance = makeSingleInstance(appName);

const HKEY_CURRENT_USER = 0x80000001n;
const RUN = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const RRF_RT_REG_SZ = 0x02, RRF_RT_REG_BINARY = 0x08;
const REG_SZ = 1;
const ERROR_SUCCESS = 0, ERROR_FILE_NOT_FOUND = 2, ERROR_INSUFFICIENT_BUFFER = 122;
const APPMODEL_ERROR_NO_PACKAGE = 15700;
const SW_SHOWNORMAL = 1;

function packageFamily(): string | null {
  const length = new Uint32Array([0]);
  const probe = GetCurrentPackageFamilyName(length, 0n);
  if (probe === APPMODEL_ERROR_NO_PACKAGE) return null;
  if (probe !== ERROR_INSUFFICIENT_BUFFER) return null;
  const buffer = new Uint8Array(length[0]! * 2);
  if (GetCurrentPackageFamilyName(length, buffer) !== ERROR_SUCCESS) return null;
  return fromWide(buffer, Math.max(length[0]! - 1, 0));
}

function appName(): string {
  return packageFamily() ?? executableName();
}

function knownFolder(id: Uint8Array): string {
  const out = new Uint8Array(8);
  const hr = SHGetKnownFolderPath(id, 0, 0n, out);
  const pointer = readPointer(out, 0);
  try {
    if (hr !== 0) throw new PlatformError("INTERNAL", new Error("SHGetKnownFolderPath failed: HRESULT 0x" + (hr >>> 0).toString(16)));
    return readWide(pointer) ?? "";
  } finally {
    CoTaskMemFree(pointer);
  }
}

function tempPath(): string {
  const units = 32768;
  const buffer = new Uint8Array(units * 2);
  const length = GetTempPathW(units, buffer);
  if (length === 0) throw new PlatformError("INTERNAL", new Error("GetTempPathW failed: error " + String(lastError())));
  return fromWide(buffer, length);
}

function join(dir: string, ...parts: string[]): string {
  return [dir.replace(/\\+$/, ""), ...parts].join("\\");
}

export const info: typeof Contract.info = async () => {
  const family = packageFamily();
  return family === null ? { id: null, packaging: "bare" } : { id: family, packaging: "msix" };
};

export const dirs: typeof Contract.dirs = async () => {
  const name = appName();
  return {
    data: join(knownFolder(FOLDERID_RoamingAppData), name),
    cache: join(knownFolder(FOLDERID_LocalAppData), name, "Cache"),
    temp: join(tempPath(), name),
  };
};

export const openUrl: typeof Contract.openUrl = async (url) => {
  const result = ShellExecuteW(0n, wide("open"), wide(checkUrl(url)), 0n, 0n, SW_SHOWNORMAL);
  // ShellExecuteW's HINSTANCE result is > 32 on success; SE_ERR_NOASSOC (31) and the others mean nothing opened.
  return result > 32n;
};

export const openSettings: typeof Contract.openSettings = async () => {
  throw new PlatformError("UNSUPPORTED_OS");
};

/** A REG_SZ / REG_BINARY value under HKCU, or null when the key or value does not exist. */
function regValue(key: string, name: string, type: number): Uint8Array | null {
  const size = new Uint32Array([0]);
  let status = RegGetValueW(HKEY_CURRENT_USER, wide(key), wide(name), type, 0n, 0n, size);
  if (status === ERROR_FILE_NOT_FOUND) return null;
  if (status !== ERROR_SUCCESS) throw new PlatformError("INTERNAL", new Error("RegGetValueW failed: error " + String(status)));
  const buffer = new Uint8Array(size[0]!);
  status = RegGetValueW(HKEY_CURRENT_USER, wide(key), wide(name), type, 0n, buffer, size);
  if (status === ERROR_FILE_NOT_FOUND) return null;
  if (status !== ERROR_SUCCESS) throw new PlatformError("INTERNAL", new Error("RegGetValueW failed: error " + String(status)));
  return buffer.subarray(0, size[0]!);
}

function exePath(): string {
  const units = 32768;
  const buffer = new Uint8Array(units * 2);
  const length = GetModuleFileNameW(0n, buffer, units);
  if (length === 0) throw new PlatformError("INTERNAL", new Error("GetModuleFileNameW failed: error " + String(lastError())));
  return fromWide(buffer, length);
}

function quote(arg: string): string {
  return /[\s"]/.test(arg) || arg === "" ? "\"" + arg.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1") + "\"" : arg;
}

function enabled(): boolean {
  const name = appName();
  if (regValue(RUN, name, RRF_RT_REG_SZ) === null) return false;
  const approved = regValue(APPROVED, name, RRF_RT_REG_BINARY);
  // StartupApproved: 02 / 06 … enabled, 03 / 07 … turned off by the user; absent means enabled.
  return !(approved !== null && approved.length > 0 && (approved[0]! & 1) === 1);
}

export const autostart: Contract.Autostart = {
  async get() { return enabled(); },
  async set(on, opts) {
    const name = appName();
    if (on) {
      // The executable is always quoted (an unquoted path with spaces would let Windows try its prefixes as programs).
      const command = ["\"" + exePath() + "\"", ...(opts?.args ?? []).map(quote)].join(" ");
      if (command.length > 260) throw new PlatformError("UNSUPPORTED_OPTION", "autostart.set: Windows runs no command longer than 260 characters from the Run key");
      const value = wide(command);
      const result = RegSetKeyValueW(HKEY_CURRENT_USER, wide(RUN), wide(name), REG_SZ, value, value.length);
      if (result !== ERROR_SUCCESS) throw new PlatformError("INTERNAL", new Error("RegSetKeyValueW failed: error " + String(result)));
      if (!enabled()) throw new PlatformError("SYSTEM_POLICY", "the user turned the autostart of this application off");
    } else {
      const result = RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(RUN), wide(name));
      if (result !== ERROR_SUCCESS && result !== ERROR_FILE_NOT_FOUND) {
        throw new PlatformError("INTERNAL", new Error("RegDeleteKeyValueW failed: error " + String(result)));
      }
    }
  },
};
