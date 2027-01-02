import { dlopen } from "lith:ffi";
import { mkdtempSync, rmSync } from "lith:fs";
import { tmpdir } from "lith:process";
import { count, pointer, release } from "@lapisui/capability-types/cf";

const { functions: sec } = dlopen("/System/Library/Frameworks/Security.framework/Security", {
  SecKeychainCreate: { arguments: ["string", "uint32", "pointer", "uint8", "pointer", "pointer"], return: "int32" },
  SecKeychainDelete: { arguments: ["pointer"], return: "int32" },
  SecKeychainOpen: { arguments: ["string", "pointer"], return: "int32" },
  SecKeychainLock: { arguments: ["pointer"], return: "int32" },
  SecKeychainCopySearchList: { arguments: ["pointer"], return: "int32" },
  SecKeychainSetSearchList: { arguments: ["pointer"], return: "int32" },
  SecKeychainGetUserInteractionAllowed: { arguments: ["pointer"], return: "int32" },
  SecKeychainSetUserInteractionAllowed: { arguments: ["uint8"], return: "int32" },
});
const { functions: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
  CFEqual: { arguments: ["pointer", "pointer"], return: "uint8" },
  CFArrayContainsValue: { arguments: ["pointer", { struct: ["int64", "int64"] }, "pointer"], return: "uint8" },
});

function check(operation: string, status: number): void {
  if (status) throw new Error(operation + " failed with status " + status);
}

export function interaction(): number {
  const out = new Uint8Array(1);
  check("interaction", sec.SecKeychainGetUserInteractionAllowed(out));
  return out[0]!;
}

/** Signing permits access prompts. Keep them off in both processes of the automated test. */
export async function withoutPrompts(run: () => Promise<void>): Promise<void> {
  const before = interaction();
  check("disable prompts", sec.SecKeychainSetUserInteractionAllowed(0));
  try {
    await run();
    if (interaction() !== 0) throw new Error("signing enabled prompts");
  } finally { check("restore prompts", sec.SecKeychainSetUserInteractionAllowed(before)); }
}

export function lock(ref: bigint): void { check("lock", sec.SecKeychainLock(ref)); }

function searchList(): bigint {
  const out = new Uint8Array(8);
  check("copy search list", sec.SecKeychainCopySearchList(out));
  return pointer(out);
}

function unchanged(before: bigint, ref: bigint): void {
  const after = searchList();
  try {
    if (cf.CFEqual(before, after)) return;
    if (cf.CFArrayContainsValue(after, [0n, BigInt(count(after))], ref)) {
      check("restore search list", sec.SecKeychainSetSearchList(before));
    }
    throw new Error("search list changed");
  } finally { release(after); }
}

export async function temporary(test: (ref: bigint, path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(tmpdir() + "/keychain-");
  const path = dir + "/private.keychain";
  try {
    // Security treats a login keychain path specially and can add it to the search list.
    if (path.includes("/login.keychain")) throw new Error("unsafe temporary directory");
    const before = searchList();
    try {
      const out = new Uint8Array(8);
      const password = crypto.getRandomValues(new Uint8Array(32));
      try { check("create", sec.SecKeychainCreate(path, password.length, password, 0, 0n, out)); }
      finally { password.fill(0); }
      const ref = pointer(out);
      try {
        unchanged(before, ref);
        await test(ref, path);
      } finally {
        try {
          check("delete", sec.SecKeychainDelete(ref));
          unchanged(before, ref);
        } finally { release(ref); }
      }
    } finally { release(before); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A child process opens only the private keychain the parent still owns. */
export async function existing(path: string, test: (ref: bigint) => Promise<void>): Promise<void> {
  const out = new Uint8Array(8);
  check("open", sec.SecKeychainOpen(path, out));
  const ref = pointer(out);
  try { await test(ref); } finally { release(ref); }
}
