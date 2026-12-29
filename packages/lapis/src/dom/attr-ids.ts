// Attribute numbers: the built-in element attributes and the common
// aria-* / data-* attributes have fixed ids that lapis-compiler writes as integer constants; any other name (a custom data-foo, an
// attribute a host sets for itself) is interned once by `attrId` and keeps its id for the life of the process. Ids are never reused,
// so a module-level `const $A_… = attrId("data-foo")` stays valid across sessions and hot patches.
// Host-agnostic: the native host keys its per-attribute predicate table (PRED_BY_ATTR) and its node attribute slots by these ids.

import { FIXED_ATTR_NAMES } from "./command-ids.js";

// Positions in FIXED_ATTR_NAMES (test/ui/commands.test.mjs checks each against the table).
export const ATTR_CLASS = 0;
export const ATTR_ID = 1;
export const ATTR_TAB_INDEX = 2;
export const ATTR_KEYBOARD_AVOIDANCE = 3;
export const ATTR_DISABLED = 6;
export const ATTR_HREF = 8;
export const ATTR_NAME = 9;
export const ATTR_SIZE = 10;
export const ATTR_VALUE = 11;
export const ATTR_TYPE = 12;
export const ATTR_PLACEHOLDER = 13;
export const ATTR_READ_ONLY = 14;
export const ATTR_MAX_LENGTH = 15;
export const ATTR_HORIZONTAL = 17;
export const ATTR_DEFAULT_VALUE = 18;
export const ATTR_AUTO_CORRECT = 24;
export const ATTR_SPELL_CHECK = 25;
export const ATTR_CLIP_PATH = 27;
export const ATTR_CLIP_RULE = 28;
export const ATTR_SRC = 29;
export const ATTR_CHECKED = 30;
export const ATTR_DATA_STATE = 31;
/** Number of fixed ids: `attrId` hands out FIXED_ATTRS and up. */
export const FIXED_ATTRS = FIXED_ATTR_NAMES.length;

const names: string[] = FIXED_ATTR_NAMES.slice();
const ids = new Map<string, number>();
/** aria-* ids (their booleans are written "true" / "false"), decided once per name. */
const aria: boolean[] = [];
for (let k = 0; k < names.length; k++) { ids.set(names[k]!, k); aria.push(names[k]!.startsWith("aria-")); }

/** The id of an attribute name (a fixed id, or one interned on first use). */
export function attrId(name: string): number {
  const id = ids.get(name);
  if (id !== undefined) return id;
  const next = names.length;
  names.push(name);
  ids.set(name, next);
  aria.push(name.startsWith("aria-"));
  return next;
}

/** The name of an attribute id. */
export function attrName(id: number): string {
  const name = names[id];
  if (name === undefined) throw new Error("lapis: unknown attribute id " + String(id));
  return name;
}

/** Whether the attribute is an aria-* attribute. */
export function attrIsAria(id: number): boolean { return aria[id] === true; }
