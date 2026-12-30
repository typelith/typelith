/**
 * The base of the library's classes that structuredClone and a message to a Worker do not copy field by field. A check for it
 * brings none of those classes into a program that does not make them.
 */
export class __PlatformObject {
  /** What a structured clone gets instead of this object; null for one that cannot be cloned. */
  __clone(): unknown { return null; }
}
