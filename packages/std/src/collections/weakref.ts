import { internal, is, str } from "lith:internal:core";
import { weakIsKey as isWeakKey, weakCell, weakDeref, weakFinAdd, weakFinRemove, weakClearKept, weakFinRegistry, weakFinTake } from "lith:internal:runtime";
import { TypeError } from "../values/errors.js";
import { __rt_toString } from "../values/core.js";
import { __PlatformObject } from "../values/platform.js";

export class WeakRef<T> extends __PlatformObject {
  get "@@toStringTag"(): string { return "WeakRef"; }
  #cell: unknown;

  constructor(target: T) {
    super();
    if (!isWeakKey(target)) throw new TypeError("WeakRef: invalid target");
    const c = weakCell(target);
    this.#cell = c;
    // AddToKeptObjects(target)
    weakDeref(c);
  }

  // The target, or undefined once it has been collected. A target seen here stays alive until the end of the current
  // job (KeepDuringJob), so two derefs in one job agree.
  deref(): T | undefined {
    return weakDeref(this.#cell) as T | undefined;
  }
}

export class FinalizationRegistry<T> extends __PlatformObject {
  get "@@toStringTag"(): string { return "FinalizationRegistry"; }
  // hidden (#): no own properties, as in JS; the brand hook below names the class for display
  #cleanup: (held: T) => void;
  @internal static __cleanupOf(r: unknown): (held: unknown) => void {
    return (r as FinalizationRegistry<unknown>).#cleanup;
  }

  constructor(cleanup: (held: T) => void) {
    super();
    if (!is.function(cleanup)) throw new TypeError("FinalizationRegistry: cleanup must be callable");
    this.#cleanup = cleanup;
  }

  register(target: unknown, held: T, token?: unknown): void {
    if (!isWeakKey(target)) throw new TypeError("FinalizationRegistry.prototype.register: invalid target");
    if (target === (held as unknown)) {
      throw new TypeError("FinalizationRegistry.prototype.register: target and holdings must not be same");
    }
    const hasToken = !is.undefined(token);
    if (hasToken && !isWeakKey(token)) throw new TypeError(invalidToken(token));
    weakFinAdd(this, target, held, token);
  }

  unregister(token: unknown): boolean {
    if (!isWeakKey(token)) throw new TypeError(invalidToken(token));
    return weakFinRemove(this, token);
  }
}

function invalidToken(token: unknown): string {
  return str.concat(str.concat("Invalid unregisterToken ('", __rt_toString(token)), "')");
}

// No allocation or user call between reading the registry and consuming the holding.
export function __weakJobEnd(): boolean {
  weakClearKept();
  const registry = weakFinRegistry();
  if (is.null(registry)) return false;
  const held = weakFinTake();
  // An ownerless runtime registration has no JS cleanup callback.
  if (is.undefined(registry)) return true;
  const cleanup = FinalizationRegistry.__cleanupOf(registry);
  cleanup(held);
  return true;
}

export {
  FinalizationRegistry as __lib_FinalizationRegistry,
  WeakRef as __lib_WeakRef,
};
