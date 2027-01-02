// A single file-based keychain for all four operations. Searching the entire list could change
// an item with the same service and account in a different keychain.
import { dlopen } from "lith:ffi";
import { execPath } from "lith:process";
import { PlatformError, type Bytes } from "@lapisui/capability-types";
import type { Interaction } from "./desktop.js";
import * as cf from "@lapisui/capability-types/cf";
import { application, checkStatus, checkUnlocked, duplicate, interactionNotAllowed, missing } from "./macos-map.js";

const { lib, functions: sec } = dlopen("/System/Library/Frameworks/Security.framework/Security", {
  SecItemAdd: { arguments: ["pointer", "pointer"], return: "int32" },
  SecItemCopyMatching: { arguments: ["pointer", "pointer"], return: "int32" },
  SecItemUpdate: { arguments: ["pointer", "pointer"], return: "int32" },
  SecItemDelete: { arguments: ["pointer"], return: "int32" },
  SecKeychainGetStatus: { arguments: ["pointer", "pointer"], return: "int32" },
  SecKeychainCopyDefault: { arguments: ["pointer"], return: "int32" },
  SecKeychainGetUserInteractionAllowed: { arguments: ["pointer"], return: "int32" },
  SecKeychainSetUserInteractionAllowed: { arguments: ["uint8"], return: "int32" },
});
const { functions: objcRuntime } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { arguments: ["string"], return: "pointer" },
  objc_sync_enter: { arguments: ["pointer"], return: "int32" },
  objc_sync_exit: { arguments: ["pointer"], return: "int32" },
});
const accessLock = objcRuntime.objc_getClass("NSObject");

const itemClass = cf.constant(lib.getSymbol("kSecClass"));
const password = cf.constant(lib.getSymbol("kSecClassGenericPassword"));
const service = cf.constant(lib.getSymbol("kSecAttrService"));
const account = cf.constant(lib.getSymbol("kSecAttrAccount"));
const valueData = cf.constant(lib.getSymbol("kSecValueData"));
const returnData = cf.constant(lib.getSymbol("kSecReturnData"));
const useKeychain = cf.constant(lib.getSymbol("kSecUseKeychain"));
const searchList = cf.constant(lib.getSymbol("kSecMatchSearchList"));

export function defaultService(): string { return application(cf.bundleId(), execPath); }

export interface Item {
  readonly account: string;
  readonly service: string;
  readonly interaction: Interaction;
  /** Borrowed for the operation. Omission selects the default file-based keychain. */
  readonly keychain: bigint | undefined;
}

function requireUnlocked(ref: bigint): void {
  const state = new Uint8Array(4);
  checkStatus(sec.SecKeychainGetStatus(ref, state));
  checkUnlocked(new DataView(state.buffer).getUint32(0, true));
}

// A keychain can lock during a call. Rule that out before blaming the item's access list
// or treating a hidden item as absent and creating a new signing key.
function checkResult(item: Item, keychain: bigint, status: number, expected?: number): void {
  if (item.interaction !== "allow" && (status === interactionNotAllowed || status === missing)) requireUnlocked(keychain);
  if (status !== expected) checkStatus(status, item.interaction);
}

// The file-based implementation does not honor LAContext's interactionNotAllowed, and the
// Security flag is process-wide. Serialize synchronous access across isolates with objc_sync
// on a shared Objective-C class, including the lookup of the default keychain.
function access<T>(item: Item, use: (keychain: bigint) => T): T {
  if (!accessLock || objcRuntime.objc_sync_enter(accessLock) !== 0) throw new PlatformError("INTERNAL");
  try {
    const allowed = new Uint8Array(1);
    if (item.interaction === "deny") {
      checkStatus(sec.SecKeychainGetUserInteractionAllowed(allowed));
      if (allowed[0]) checkStatus(sec.SecKeychainSetUserInteractionAllowed(0));
    }
    try {
      let ref = item.keychain;
      if (ref === undefined) {
        const out = new Uint8Array(8);
        checkStatus(sec.SecKeychainCopyDefault(out));
        ref = cf.pointer(out);
      }
      if (!ref) throw new PlatformError("INTERNAL");
      try {
        if (item.interaction !== "allow") requireUnlocked(ref);
        return use(ref);
      } finally { if (item.keychain === undefined) cf.release(ref); }
    } finally {
      if (allowed[0]) checkStatus(sec.SecKeychainSetUserInteractionAllowed(1));
    }
  } finally {
    objcRuntime.objc_sync_exit(accessLock);
  }
}

function query<T>(item: Item, keychain: bigint, add: boolean, run: (dict: bigint) => T): T {
  const dict = cf.dictionary();
  try {
    cf.set(dict, itemClass, password);
    cf.setString(dict, service, item.service);
    cf.setString(dict, account, item.account);
    if (add) cf.set(dict, useKeychain, keychain);
    else cf.setList(dict, searchList, keychain);
    return run(dict);
  } finally { cf.release(dict); }
}

export function readSecret(item: Item): Bytes | null {
  return access(item, keychain => query(item, keychain, false, dict => {
    cf.set(dict, returnData, cf.yes);
    const out = new Uint8Array(8);
    const status = sec.SecItemCopyMatching(dict, out);
    checkResult(item, keychain, status, missing);
    if (status === missing) return null;
    const data = cf.pointer(out);
    try { return cf.copyData(data); } finally { cf.release(data); }
  }));
}

export function writeSecret(item: Item, bytes: Uint8Array, replace: boolean): boolean {
  return access(item, keychain => cf.withData(bytes, data => {
    const status = query(item, keychain, true, dict => {
      cf.set(dict, valueData, data);
      return sec.SecItemAdd(dict, 0n);
    });
    checkResult(item, keychain, status, duplicate);
    if (status !== duplicate) return true;
    if (!replace) return false;
    return query(item, keychain, false, dict => {
      const changes = cf.dictionary();
      try {
        cf.set(changes, valueData, data);
        checkResult(item, keychain, sec.SecItemUpdate(dict, changes));
        return true;
      } finally { cf.release(changes); }
    });
  }));
}

export function removeSecret(item: Item): void {
  access(item, keychain => query(item, keychain, false, dict => {
    checkResult(item, keychain, sec.SecItemDelete(dict), missing);
  }));
}
