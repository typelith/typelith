import { internal } from "lith:internal:core";

/** What console.log prints of an object that holds something, but not in properties. */
export class __Shown {
  readonly form: number;
  readonly parts: unknown[];
  /** The text before the braces. A container has its `size` instead (-1 for all others) and is called by its class and its tag. */
  readonly name: string;
  readonly size: number;
  /** The text for all of it where it is nested too deep, `[name]` by default; null when it is shown there too. */
  readonly deep: string | null | undefined;
  /** A text of its own before the first part. */
  readonly note: string;
  /** False for the classes of the Web, which Node prints by a method of their own: without the properties that a program added, and laid out as if they were not nested. */
  readonly added: boolean;
  constructor(form: number, parts: unknown[], what: string | number, deep?: string | null, note = "", added = true) {
    this.form = form;
    this.parts = parts;
    this.name = typeof what === "string" ? what : "";
    this.size = typeof what === "string" ? -1 : what;
    this.deep = deep;
    this.note = note;
    this.added = added;
  }
}
// `form`: the elements of an array; parts that are shown by themselves; or key and value following each other, shown as
// `[ key, value ]`, `key => value` or properties. With SHOWN_TEXT there are no braces unless the program added properties.
export const SHOWN_ELEMENTS = 0;
export const SHOWN_LIST = 1;
export const SHOWN_ENTRIES = 2;
export const SHOWN_PAIRS = 3;
export const SHOWN_FIELDS = 4;
export const SHOWN_TEXT = 5;

/** A class of the Web, by the names and values that Node shows. */
export function __fields(name: string, parts: unknown[], deep?: string | null): __Shown {
  return new __Shown(SHOWN_FIELDS, parts, name, deep, "", false);
}

/**
 * The base of the library's classes that structuredClone and a message to a Worker do not copy field by field. A check for it
 * brings none of those classes into a program that does not make them.
 */
export class __PlatformObject {
  /** What a structured clone gets instead of this object; null for one that cannot be cloned. */
  @internal __clone(): unknown { return null; }
  /** null for an object that is printed like one of a program. Of a container, `limit` parts are enough. */
  @internal __shown(limit: number): __Shown | null { return null; }
}
