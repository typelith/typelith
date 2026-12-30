// Windows Start-menu shortcut & AUMID registration for desktop WinRT ToastNotificationManager:
// unpackaged Win32 apps must set a process AUMID (SetCurrentProcessExplicitAppUserModelID) and have a
// Start Menu Programs `.lnk` carrying System.AppUserModel.ID (PKEY_AppUserModel_ID) pointing to the exe.
// Uses CoCreateInstance(CLSID_ShellLink) -> IShellLinkW::SetPath -> IPropertyStore::SetValue/Commit -> IPersistFile::Save.
import { fromPointer, toBuffer } from "lith:ffi";
import { existsSync } from "lith:fs";
import { PlatformError } from "@lapisui/capability-types";
import { NativeBlock, executableName, fromWide, guid, lastError, readPointer, readWide, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import {
  CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, FOLDERID_Programs, GetCurrentPackageFamilyName,
  GetModuleFileNameW, SHGetKnownFolderPath, SetCurrentProcessExplicitAppUserModelID,
} from "../gen/windows.gen.js";

const CLSCTX_INPROC_SERVER = 1;
const COINIT_APARTMENTTHREADED = 0x2;
const ERROR_SUCCESS = 0;
const ERROR_INSUFFICIENT_BUFFER = 122;
const APPMODEL_ERROR_NO_PACKAGE = 15700;

const CLSID_SHELL_LINK = guid("{00021401-0000-0000-C000-000000000046}");
const IID_ISHELL_LINK_W = guid("{000214F9-0000-0000-C000-000000000046}");
const IID_IPROPERTY_STORE = guid("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}");
const IID_IPERSIST_FILE = guid("{0000010b-0000-0000-C000-000000000046}");
const PKEY_APP_USER_MODEL_ID_FMTID = guid("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}");
const VT_LPWSTR = 31;

function vtableSlot(obj: bigint, index: number): bigint {
  const vtbl = readPointer(toBuffer(obj, 8), 0);
  return readPointer(toBuffer(vtbl + BigInt(index * 8), 8), 0);
}

function comRelease(obj: bigint): void {
  if (obj === 0n) return;
  const release = fromPointer(vtableSlot(obj, 2), { arguments: ["pointer"], return: "uint32" } as const);
  release(obj);
}

function comQueryInterface(obj: bigint, iid: Uint8Array): bigint {
  const qi = fromPointer(vtableSlot(obj, 0), { arguments: ["pointer", "pointer", "pointer"], return: "int32" } as const);
  const out = new Uint8Array(8);
  const hr = qi(obj, iid, out);
  if (hr < 0) throw new PlatformError("INTERNAL", new Error("QueryInterface failed: HRESULT 0x" + (hr >>> 0).toString(16)));
  return readPointer(out, 0);
}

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
  if (cached !== null) return cached;
  const pkg = packageFamily();
  if (pkg !== null) {
    cached = { aumid: pkg, packaged: true, shortcutPath: null };
    return cached;
  }
  const app = executableName();
  const aumid = "Typelith." + app.replace(/[^A-Za-z0-9._-]/g, "_");
  SetCurrentProcessExplicitAppUserModelID(wide(aumid));

  let lnkPath = programsDir().replace(/\\+$/, "") + "\\" + app + ".lnk";
  const target = exePath();

  const initHr = CoInitializeEx(0n, COINIT_APARTMENTTHREADED);
  const shouldUninit = initHr === 0 || initHr === 1;
  let shellLink = 0n;
  let propStore = 0n;
  let persistFile = 0n;
  const aumidBlock = NativeBlock.of(wide(aumid));
  try {
    const out = new Uint8Array(8);
    const hrCreate = CoCreateInstance(CLSID_SHELL_LINK, 0n, CLSCTX_INPROC_SERVER, IID_ISHELL_LINK_W, out);
    if (hrCreate < 0) throw new PlatformError("INTERNAL", new Error("CoCreateInstance(ShellLink) failed: 0x" + (hrCreate >>> 0).toString(16)));
    shellLink = readPointer(out, 0);
    persistFile = comQueryInterface(shellLink, IID_IPERSIST_FILE);

    // A shortcut of this name may be there. If it starts this program, keep what is in it (IPersistFile::Load, slot 5, then
    // IShellLinkW::GetPath, slot 3); if it starts another, leave it alone and take a name of our own.
    if (existsSync(lnkPath)) {
      const load = fromPointer(vtableSlot(persistFile, 5), { arguments: ["pointer", "pointer", "uint32"], return: "int32" } as const);
      const getPath = fromPointer(vtableSlot(shellLink, 3), { arguments: ["pointer", "pointer", "int32", "pointer", "uint32"], return: "int32" } as const);
      const had = new Uint8Array(32768 * 2);
      if (load(persistFile, wide(lnkPath), 2) < 0 || getPath(shellLink, had, 32768, 0n, 0) < 0 || fromWide(had).toLowerCase() !== target.toLowerCase()) {
        lnkPath = lnkPath.slice(0, -".lnk".length) + " (" + aumid + ").lnk";
      }
    }

    // IShellLinkW::SetPath (slot 20)
    const setPath = fromPointer(vtableSlot(shellLink, 20), { arguments: ["pointer", "pointer"], return: "int32" } as const);
    const hrPath = setPath(shellLink, wide(target));
    if (hrPath < 0) throw new PlatformError("INTERNAL", new Error("IShellLinkW::SetPath failed: 0x" + (hrPath >>> 0).toString(16)));

    // IPropertyStore::SetValue (slot 6) & Commit (slot 7)
    propStore = comQueryInterface(shellLink, IID_IPROPERTY_STORE);
    const pkey = new Uint8Array(20);
    pkey.set(PKEY_APP_USER_MODEL_ID_FMTID, 0);
    writeU32(pkey, 16, 5);
    const propvar = new Uint8Array(24);
    propvar[0] = VT_LPWSTR & 0xff;
    propvar[1] = (VT_LPWSTR >>> 8) & 0xff;
    writePointer(propvar, 8, aumidBlock.address);
    const setValue = fromPointer(vtableSlot(propStore, 6), { arguments: ["pointer", "pointer", "pointer"], return: "int32" } as const);
    const hrVal = setValue(propStore, pkey, propvar);
    if (hrVal < 0) throw new PlatformError("INTERNAL", new Error("IPropertyStore::SetValue failed: 0x" + (hrVal >>> 0).toString(16)));
    const commit = fromPointer(vtableSlot(propStore, 7), { arguments: ["pointer"], return: "int32" } as const);
    const hrCommit = commit(propStore);
    if (hrCommit < 0) throw new PlatformError("INTERNAL", new Error("IPropertyStore::Commit failed: 0x" + (hrCommit >>> 0).toString(16)));

    // IPersistFile::Save (slot 6)
    const save = fromPointer(vtableSlot(persistFile, 6), { arguments: ["pointer", "pointer", "int32"], return: "int32" } as const);
    const hrSave = save(persistFile, wide(lnkPath), 1);
    if (hrSave < 0) throw new PlatformError("INTERNAL", new Error("IPersistFile::Save failed: 0x" + (hrSave >>> 0).toString(16)));
  } finally {
    aumidBlock.free();
    comRelease(persistFile);
    comRelease(propStore);
    comRelease(shellLink);
    if (shouldUninit) CoUninitialize();
  }

  cached = { aumid, packaged: false, shortcutPath: lnkPath };
  return cached;
}
