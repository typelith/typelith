import { internal } from "lith:internal:core";

/**
 * The base of the library's classes that structuredClone and a message to a Worker do not copy field by field. A check for it
 * brings none of those classes into a program that does not make them.
 */
export class __PlatformObject {
  /** What a structured clone gets instead of this object; null for one that cannot be cloned. */
  @internal __clone(): unknown { return null; }
}

/** The base of Promise, for console.log: a program that only prints text does not link the module of promises. */
export class __Settleable {
  /** What the promise was settled with; null while it is pending. */
  @internal __settled(): { rejected: boolean; value: unknown } | null { return null; }
}
