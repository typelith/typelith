// Helpers shared by macOS capability hosts built on `objc` of lith:ffi.
import { objc } from "lith:ffi";
import { PlatformError, type PlatformErrorCode } from "./index.js";

export type ObjcErrorMapper = (error: objc.ObjcError) => PlatformErrorCode | PlatformError | undefined;

/** Turns an error from an Objective-C call into a PlatformError. Framework-specific domain/code rules go in `map`. */
export function objcError(error: unknown, map?: ObjcErrorMapper): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof objc.ObjcError) {
    const mapped = map?.(error);
    if (mapped instanceof PlatformError) return mapped;
    if (mapped !== undefined) return new PlatformError(mapped, error);
  }
  return new PlatformError("INTERNAL", error);
}

/** Turns an Objective-C `(value, error)` completion handler into a Promise. */
export function objcResult<T>(invoke: (done: (value: T, error: objc.ObjcError | null) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    invoke((value, error) => { if (error !== null) reject(error); else resolve(value); });
  });
}

/** Turns an Objective-C `(error)` completion handler into a Promise. */
export function objcVoid(invoke: (done: (error: objc.ObjcError | null) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    invoke(error => { if (error !== null) reject(error); else resolve(); });
  });
}

const NOTIFICATION_BLOCK = { block: ["NSNotification"], return: "void" } as const;

function makeCenterApi() {
  const cls = objc.find("NSNotificationCenter");
  return {
    defaultCenter: cls.staticProperty("defaultCenter", "NSNotificationCenter"),
    addObserver: cls.method("addObserverForName:object:queue:usingBlock:", {
      arguments: ["NSString?", "id?", "NSOperationQueue?", NOTIFICATION_BLOCK],
      return: "id",
    }),
    removeObserver: cls.method("removeObserver:", { arguments: ["id"], return: "void" }),
  };
}
let centerApi: ReturnType<typeof makeCenterApi> | undefined;
function notificationCenter() { return centerApi ??= makeCenterApi(); }

/** Observes one or more NSNotificationCenter notifications until `close()` is called. */
export function observeNotifications(
  names: string | readonly string[],
  listener: () => void,
): { close(): void; [Symbol.dispose](): void } {
  const api = notificationCenter();
  const center = api.defaultCenter.get();
  const list = typeof names === "string" ? [names] : names;
  const tokens: objc.Instance<"id">[] = [];
  const blocks: objc.Implementation<"id">[] = [];
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    for (const token of tokens) {
      try { api.removeObserver(center, token); } finally { token.close(); }
    }
    tokens.length = 0;
    for (const b of blocks) b.close();
    blocks.length = 0;
    center.close();
  };
  try {
    for (const name of list) {
      const b = objc.block(NOTIFICATION_BLOCK, (note) => {
        try { listener(); } finally { note.close(); }
      });
      b.ref();
      blocks.push(b);
      tokens.push(api.addObserver(center, name, null, null, b));
    }
  } catch (error) {
    close();
    throw objcError(error);
  }
  return { close, [Symbol.dispose]: close };
}
