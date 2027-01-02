import { PlatformError, type Bytes } from "@lapisui/capability-types";
import { executableName, readPointer, readU32, wide } from "@typelith/bindgen-windows/win32";
import { env } from "lith:process";
import * as win from "../../gen/windows-signing.gen.js";
import type { SigningKey } from "../../signing.ts";

const silent = 0x40; // NCRYPT_SILENT_FLAG. Never set MACHINE_KEY or OVERWRITE_KEY.
const platform = "Microsoft Platform Crypto Provider", software = "Microsoft Software Key Storage Provider";
const missing = (status: number) => status === 0x80090016 || status === 0x80090011; // NTE_BAD_KEYSET, NTE_NOT_FOUND
const unavailable = (status: number) => [0x80090013, 0x80090019, 0x8009001d, 0x8009001e, 0x80090029,
  0x80090035, 0x8028400f].includes(status); // no provider, unsupported, NTE_DEVICE_NOT_FOUND, TBS_E_TPM_NOT_FOUND

function check(status: number, canFallback = false): void {
  if (!status) return;
  switch (status >>> 0) {
    case 0x80090022: case 0x8009002e: throw new PlatformError("LOCKED"); // silent context / UI required
    case 0x80090010: case 0x80070005: throw new PlatformError("PERMISSION_DENIED");
    // NTE_DEVICE_NOT_READY: the TPM is there and does not answer now. A software key must not stand in for its key.
    case 0x80090030: throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  if (canFallback) return;
  if (unavailable(status >>> 0) || (status >>> 0) === 0x80090008) throw new PlatformError("UNSUPPORTED_OS");
  throw new PlatformError("KEY_INVALIDATED", "CNG status " + (status >>> 0).toString(16));
}

// An unavailable TPM is optional. An existing key that cannot be opened is an error.
function open(provider: string, name: Uint8Array, create: boolean): bigint {
  const out = new Uint8Array(8);
  const result = win.NCryptOpenStorageProvider(out, wide(provider), 0) >>> 0;
  if (result) {
    if (!unavailable(result)) check(result);
    if (provider === platform) return 0n;
    throw new PlatformError("UNSUPPORTED_OS");
  }
  const ksp = readPointer(out, 0);
  try {
    const status = win.NCryptOpenKey(ksp, out, name, 0, silent) >>> 0;
    if (!status) return readPointer(out, 0);
    if (!missing(status)) {
      if (provider === platform && unavailable(status)) return 0n;
      check(status);
    }
    if (!create) return 0n;
    const rc = win.NCryptCreatePersistedKey(ksp, out, wide("ECDSA_P256"), name, 0, 0) >>> 0;
    if (rc === 0x8009000f) { // NTE_EXISTS
      check(win.NCryptOpenKey(ksp, out, name, 0, silent));
      return readPointer(out, 0);
    }
    if (rc) { check(rc, provider === platform); return 0n; }
    const key = readPointer(out, 0);
    const error = win.NCryptSetProperty(key, wide("Export Policy"), new Uint8Array(4), 4, 0) ||
      win.NCryptFinalizeKey(key, silent);
    if (!error) return key;
    win.NCryptFreeObject(key);
    check(error, provider === platform);
    return 0n;
  } finally { win.NCryptFreeObject(ksp); }
}

function withKey<T>(id: string, create: boolean, use?: (key: bigint, hardware: boolean) => T): T | null {
  const name = wide(executableName() + ":lapis.signing:" + new TextEncoder().encode(id).toHex());
  // Serialize selection across processes, including fallback between the two independent KSP namespaces.
  const lock = win.CreateMutexW(0n, 0, wide(`Global\\org.lapis.keychain.SigningKey.${env["USERDOMAIN"]}.${env["USERNAME"]}`));
  if (!lock) throw new PlatformError("INTERNAL");
  let key = 0n, owned = false;
  try {
    const wait = win.WaitForSingleObject(lock, 30000);
    owned = wait === 0 || wait === 0x80; // WAIT_ABANDONED also grants ownership
    if (!owned) throw new PlatformError("INTERNAL");
    const desktop = win.OpenInputDesktop(0, 0, 0x100); // DESKTOP_SWITCHDESKTOP requires access to the active desktop
    if (!desktop) throw new PlatformError("LOCKED");
    win.CloseDesktop(desktop);
    // Probe both stores before creating, even if the TPM became available since the last launch.
    for (const make of create ? [false, true] : [false]) {
      for (const provider of [platform, software]) {
        key = open(provider, name, make);
        if (!key) continue;
        if (use) return use(key, provider === platform);
        // Not silent: the provider of the TPM refuses the flag here (NTE_BAD_FLAGS), and a key without a UI policy asks nobody.
        check(win.NCryptDeleteKey(key, 0));
        key = 0n; // success frees the key
        return null;
      }
    }
    return null;
  } finally {
    if (key > 0n) win.NCryptFreeObject(key);
    if (owned) win.ReleaseMutex(lock);
    win.CloseHandle(lock);
  }
}

function describe(key: bigint, hardware: boolean): SigningKey {
  const blob = new Uint8Array(72), size = new Uint8Array(4);
  check(win.NCryptExportKey(key, 0n, wide("ECCPUBLICBLOB"), 0n, blob, blob.length, size, 0));
  if (readU32(size, 0) !== 72 || readU32(blob, 0) !== 0x31534345 || readU32(blob, 4) !== 32) throw new PlatformError("KEY_INVALIDATED");
  const publicKey = blob.slice(7);
  publicKey[0] = 4;
  return { publicKey, protection: hardware ? "hardware" : "system" };
}

export async function getKey(id: string): Promise<SigningKey | null> { return withKey(id, false, describe); }
export async function createKey(id: string): Promise<SigningKey> { return withKey(id, true, describe)!; }
export async function removeKey(id: string): Promise<void> { withKey(id, false); }
export async function sign(id: string, data: Uint8Array): Promise<Bytes> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice()));
  const signature = withKey(id, false, key => {
    const out = new Uint8Array(64), size = new Uint8Array(4);
    check(win.NCryptSignHash(key, 0n, digest, digest.length, out, out.length, size, silent));
    if (readU32(size, 0) !== 64) throw new PlatformError("KEY_INVALIDATED");
    return out;
  });
  if (!signature) throw new PlatformError("KEY_INVALIDATED");
  return signature;
}
