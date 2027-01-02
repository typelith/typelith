// Windows Start-menu shortcut & AUMID registration for desktop WinRT ToastNotificationManager:
// unpackaged Win32 apps must set a process AUMID (SetCurrentProcessExplicitAppUserModelID) and have a
// Start Menu Programs `.lnk` carrying System.AppUserModel.ID (PKEY_AppUserModel_ID) pointing to the exe.
// Uses wincom ShellLink -> IPersistFile -> IPropertyStore from ../gen/windows-com.gen.ts.
import { existsSync } from "lith:fs";
import { PlatformError } from "@lapisui/capability-types";
import { windowsError } from "@typelith/bindgen-windows/errors";
import { executableName, fromWide, lastError, readPointer, readWide, wide } from "@typelith/bindgen-windows/win32";
import {
  CloseHandle, CoTaskMemFree, CreateMutexW, FOLDERID_Programs, GetCurrentPackageFamilyName,
  GetModuleFileNameW, ReleaseMutex, SHGetKnownFolderPath, SetCurrentProcessExplicitAppUserModelID, WaitForSingleObject,
} from "../gen/windows.gen.js";
import { IPersistFile, IPropertyStore, STGM, ShellLink } from "../gen/windows-com.gen.js";

const WAIT_OBJECT_0 = 0, WAIT_ABANDONED = 0x80;
const ERROR_SUCCESS = 0;
const ERROR_INSUFFICIENT_BUFFER = 122;
const APPMODEL_ERROR_NO_PACKAGE = 15700;
const PKEY_APP_USER_MODEL_ID = { fmtid: "9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3", pid: 5 } as const;

function packageFamily(): string | null {
  const len = new Uint32Array([0]);
  const probe = GetCurrentPackageFamilyName(len, 0n);
  if (probe === APPMODEL_ERROR_NO_PACKAGE || probe !== ERROR_INSUFFICIENT_BUFFER) return null;
  const buf = new Uint8Array(len[0]! * 2);
  if (GetCurrentPackageFamilyName(len, buf) !== ERROR_SUCCESS) return null;
  return fromWide(buf, Math.max(len[0]! - 1, 0));
}

function exePath(): string {
  const buf = new Uint8Array(32768 * 2);
  const n = GetModuleFileNameW(0n, buf, 32768);
  if (n === 0) throw new PlatformError("INTERNAL", new Error("GetModuleFileNameW failed: error " + String(lastError())));
  return fromWide(buf, n);
}

function programsDir(): string {
  const out = new Uint8Array(8);
  const hr = SHGetKnownFolderPath(FOLDERID_Programs, 0, 0n, out);
  const ptr = readPointer(out, 0);
  try {
    if (hr < 0) throw new PlatformError("INTERNAL", new Error("SHGetKnownFolderPath(Programs) failed: HRESULT 0x" + (hr >>> 0).toString(16)));
    return readWide(ptr) ?? "";
  } finally {
    CoTaskMemFree(ptr);
  }
}

export interface RegisteredAumid {
  readonly aumid: string;
  readonly packaged: boolean;
  readonly shortcutPath: string | null;
}

let cached: RegisteredAumid | null = null;

/** Ensures the process has an AUMID and (when unpackaged) a Start Menu shortcut carrying PKEY_AppUserModel_ID. */
export function ensureAumid(): RegisteredAumid {
  return cached ??= alone(register);
}

/** Runs `action` while no other thread and no other process of this session does. Windows keeps the AUMID of the process where two threads
 *  that set it at once corrupt the heap, and two that write the shortcut get in the way of each other. */
function alone<T>(action: () => T): T {
  const mutex = CreateMutexW(0n, 0, wide("Local\\Typelith.notifications.aumid"));
  if (mutex === 0n) throw new PlatformError("INTERNAL", new Error("CreateMutexW failed: error " + String(lastError())));
  try {
    const state = WaitForSingleObject(mutex, 30_000);
    if (state !== WAIT_OBJECT_0 && state !== WAIT_ABANDONED) throw new PlatformError("INTERNAL", new Error("the shortcut of the program is being written by another one: " + String(state)));
    try { return action(); } finally { ReleaseMutex(mutex); }
  } finally {
    CloseHandle(mutex);
  }
}

function register(): RegisteredAumid {
  const pkg = packageFamily();
  if (pkg !== null) {
    return { aumid: pkg, packaged: true, shortcutPath: null };
  }
  const app = executableName();
  const aumid = "Typelith." + app.replace(/[^A-Za-z0-9._-]/g, "_");
  SetCurrentProcessExplicitAppUserModelID(wide(aumid));

  let lnkPath = programsDir().replace(/\\+$/, "") + "\\" + app + ".lnk";
  const target = exePath();

  try {
    using link = ShellLink.create({ context: "inproc" });
    using persistFile = IPersistFile.from(link);

    // A shortcut of this name may be there. If it starts this program, keep what is in it;
    // if it starts another, leave it alone and take a name of our own.
    if (existsSync(lnkPath)) {
      let same = false;
      try {
        persistFile.load(lnkPath, STGM.STGM_READWRITE);
        const buf = Array.from({ length: 4096 }, () => 0);
        if (link.getPath(buf, buf.length, 0n, 0) >= 0) {
          const nul = buf.indexOf(0);
          const had = String.fromCharCode(...(nul < 0 ? buf : buf.slice(0, nul)));
          same = had.toLowerCase() === target.toLowerCase();
        }
      } catch { /* unreadable shortcut: keep a name of our own */ }
      if (!same) lnkPath = lnkPath.slice(0, -".lnk".length) + " (" + aumid + ").lnk";
    }

    link.setPath(target);
    using propStore = IPropertyStore.from(link);
    propStore.setValue(PKEY_APP_USER_MODEL_ID, aumid);
    propStore.commit();
    persistFile.save(lnkPath, true);
  } catch (err) {
    throw windowsError(err);
  }

  return { aumid, packaged: false, shortcutPath: lnkPath };
}
