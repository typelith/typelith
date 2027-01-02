// Windows: the Credential Manager (advapi32 CredWriteW / CredReadW / CredDeleteW), bound by
// ../gen/windows.gen.ts (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots).
// The default service is the executable's name (an unpackaged program has no other identity). One generic credential
// per (service, account): TargetName "<service>/<account>" (see `targets` for slashes), UserName "<account>". Passwords are
// stored as UTF-16LE (what the Credential Manager UI and `cmdkey` expect), bytes as given. The blob limit is
// CRED_MAX_CREDENTIAL_BLOB_SIZE (2,560 bytes): larger values are TOO_LARGE. Persistence is CRED_PERSIST_LOCAL_MACHINE for
// both afterFirstUnlock classes (never roaming to other machines); `interaction` has no meaning here (no prompt is ever shown).
import { checkItem } from "./desktop.js";
import type * as Contract from "../contract.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { NativeBlock, executableName, fromWide, lastError, readPointer, readU32, readWide, wide, writePointer, writeU32 } from "@typelith/bindgen-windows/win32";
import { toBuffer } from "lith:ffi";
import {
  CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CredDeleteW, CredFree, CredReadW, CredWriteW,
} from "../gen/windows.gen.js";

const CRED_MAX_CREDENTIAL_BLOB_SIZE = 5 * 512;
const ERROR_NOT_FOUND = 1168;
const ERROR_NO_SUCH_LOGON_SESSION = 1312;
const F = CREDENTIALW.fields;

/** The credential's names. "a/b" + "c" and "a" + "b/c" would share "a/b/c", and Windows compares target names without case, so a
 *  pair with a slash or a capital in it is written with both parts escaped and "//" between them, a name no other pair has.
 *  Earlier versions wrote "a/b/c": `old`. */
function targets(account: string, opts: Contract.KeychainOptions | undefined): { readonly name: string; readonly old: string | undefined } {
  checkItem(account, opts);
  const space = opts?.service ?? executableName();
  const plain = space + "/" + account;
  if (!space.includes("/") && !account.includes("/") && plain === plain.toLowerCase()) return { name: plain, old: undefined };
  const escape = (part: string): string => part.replace(/[%/\p{Lu}\p{Lt}]/gu, c => c === "%" ? "%25" : c === "/" ? "%2F" : `%u${c.codePointAt(0)!.toString(16)};`);
  return { name: escape(space) + "//" + escape(account), old: plain };
}

function failure(what: string, code: number): PlatformError {
  const cause = new Error(what + " failed: Win32 error " + String(code));
  return new PlatformError(code === ERROR_NO_SUCH_LOGON_SESSION ? "SYSTEM_POLICY" : "INTERNAL", cause);
}

function write(account: string, blob: Uint8Array, opts: Contract.KeychainOptions | undefined): void {
  const { name: target, old } = targets(account, opts);
  if (blob.length > CRED_MAX_CREDENTIAL_BLOB_SIZE) throw new PlatformError("TOO_LARGE");
  const name = NativeBlock.of(wide(target));
  const user = NativeBlock.of(wide(account));
  const data = NativeBlock.of(blob);
  try {
    const cred = new Uint8Array(CREDENTIALW.size);
    writeU32(cred, F.Type.offset, CRED_TYPE_GENERIC);
    writePointer(cred, F.TargetName.offset, name.address);
    writeU32(cred, F.CredentialBlobSize.offset, blob.length);
    writePointer(cred, F.CredentialBlob.offset, blob.length === 0 ? 0n : data.address);
    writeU32(cred, F.Persist.offset, CRED_PERSIST_LOCAL_MACHINE);
    writePointer(cred, F.UserName.offset, user.address);
    if (CredWriteW(cred, 0) === 0) throw failure("CredWriteW", lastError());
    // The new item is stored and found first: an earlier one that stays does not undo that. remove takes both.
    // The line names neither the item nor its content, nor the error's, whose text might.
    if (old !== undefined) try { removeTarget(old, account, true); } catch { console.error("@lapisui/keychain: an item was stored, but the copy an earlier version of the program made of it could not be deleted from the Windows Credential Manager"); }
  } finally {
    name.free();
    user.free();
    data.view().fill(0);
    data.free();
  }
}

/** The blob of the credential `name`, or null when there is none or its UserName is another account. `exact`: nor one written under the name
 *  with other capitals, which Windows finds all the same: an earlier name of "A" + "c" is the current name of "a" + "c". */
function blobOf(name: string, account: string, exact = false): Bytes | null {
  const out = new Uint8Array(8);
  if (CredReadW(wide(name), CRED_TYPE_GENERIC, 0, out) === 0) {
    const code = lastError();
    if (code === ERROR_NOT_FOUND) return null;
    throw failure("CredReadW", code);
  }
  const pointer = readPointer(out, 0);
  try {
    const cred = toBuffer(pointer, CREDENTIALW.size);
    if (readWide(readPointer(cred, F.UserName.offset)) !== account) return null;
    if (exact && readWide(readPointer(cred, F.TargetName.offset)) !== name) return null;
    const size = readU32(cred, F.CredentialBlobSize.offset);
    return size === 0 ? new Uint8Array(0) : ownBytes(toBuffer(readPointer(cred, F.CredentialBlob.offset), size));
  } finally {
    CredFree(pointer);
  }
}

function read(account: string, opts: Contract.KeychainOptions | undefined): Bytes | null {
  const { name, old } = targets(account, opts);
  return blobOf(name, account) ?? (old === undefined ? null : blobOf(old, account, true));
}

function removeTarget(name: string, account: string, exact = false): void {
  const blob = blobOf(name, account, exact);
  if (blob === null) return;
  blob.fill(0);
  if (CredDeleteW(wide(name), CRED_TYPE_GENERIC, 0) === 0) {
    const code = lastError();
    if (code !== ERROR_NOT_FOUND) throw failure("CredDeleteW", code);
  }
}

function utf16(text: string): Uint8Array {
  const all = wide(text);
  return all.subarray(0, all.length - 2);
}

export const getPassword: typeof Contract.getPassword = async (account, opts) => {
  const blob = read(account, opts);
  if (blob === null) return null;
  try {
    if (blob.length % 2 !== 0) throw new PlatformError("CORRUPT");
    return fromWide(blob);
  } finally { blob.fill(0); }
};

export const getBytes: typeof Contract.getBytes = async (account, opts) => read(account, opts);

export const setPassword: typeof Contract.setPassword = async (account, password, opts) => {
  const blob = utf16(password);
  try { write(account, blob, opts); } finally { blob.fill(0); }
};

export const setBytes: typeof Contract.setBytes = async (account, bytes, opts) => {
  write(account, bytes, opts);
};

export const remove: typeof Contract.remove = async (account, opts) => {
  const { name, old } = targets(account, opts);
  if (old !== undefined) removeTarget(old, account, true); // first: the item that is left when this fails is the current one
  removeTarget(name, account);
};
