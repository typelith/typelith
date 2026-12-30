// The accelerator syntax of the contract ("Ctrl+Alt+K": Ctrl, Alt, Shift, Meta and a KeyboardEvent.key joined by "+";
// "Space" names the space key) as modifiers and an X11 keysym / an XDG shortcuts trigger string. Pure: no native import.
import { PlatformError } from "@lapisui/capability-types";

export interface Accelerator {
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
  /** The key as written (a KeyboardEvent.key value). */
  readonly key: string;
}

const MODIFIERS = new Map<string, "ctrl" | "alt" | "shift" | "meta">([
  ["ctrl", "ctrl"], ["control", "ctrl"], ["alt", "alt"], ["option", "alt"], ["shift", "shift"], ["meta", "meta"], ["super", "meta"], ["cmd", "meta"], ["command", "meta"],
]);

const KEY_ALIASES = new Map<string, string>([
  ["space", " "], ["return", "enter"], ["esc", "escape"], ["left", "arrowleft"], ["right", "arrowright"], ["up", "arrowup"], ["down", "arrowdown"],
]);

/** Canonical DOM `KeyboardEvent.key` comparison value (lower case, with contract aliases normalized). */
export function canonicalKey(key: string): string {
  const lower = key.toLowerCase();
  return KEY_ALIASES.get(lower) ?? lower;
}

/** Keys that are not one character, by canonicalKey: the X11 keysym (X11/keysymdef.h) and its XKB name. */
const NAMED = new Map<string, readonly [number, string]>([
  [" ", [0x20, "space"]], ["enter", [0xff0d, "Return"]], ["escape", [0xff1b, "Escape"]], ["tab", [0xff09, "Tab"]], ["backspace", [0xff08, "BackSpace"]],
  ["delete", [0xffff, "Delete"]], ["insert", [0xff63, "Insert"]], ["home", [0xff50, "Home"]], ["end", [0xff57, "End"]],
  ["pageup", [0xff55, "Page_Up"]], ["pagedown", [0xff56, "Page_Down"]],
  ["arrowleft", [0xff51, "Left"]], ["arrowup", [0xff52, "Up"]], ["arrowright", [0xff53, "Right"]], ["arrowdown", [0xff54, "Down"]],
]);

/** The XKB names of the ASCII punctuation, in character order. */
const PUNCTUATION = new Map(Array.from("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~", (c, i) => [c, (
  "exclam quotedbl numbersign dollar percent ampersand apostrophe parenleft parenright asterisk plus comma minus period slash colon semicolon "
  + "less equal greater question at bracketleft backslash bracketright asciicircum underscore grave braceleft bar braceright asciitilde").split(" ")[i]!]));

/** The accelerator as parts; UNSUPPORTED_OPTION for duplicate modifiers, no key, or more than one key. */
export function parseAccelerator(text: string): Accelerator {
  let ctrl = false, alt = false, shift = false, meta = false;
  let key: string | undefined;
  // "+" itself is a key: "Ctrl++" ends in an empty part after a "+"
  const parts = text.endsWith("++") ? [...text.slice(0, -2).split("+"), "+"] : text.split("+");
  for (const raw of parts) {
    const part = raw.trim();
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (modifier !== undefined && key === undefined) {
      if (modifier === "ctrl") { if (ctrl) throw new PlatformError("UNSUPPORTED_OPTION", `duplicate modifier in "${text}"`); ctrl = true; }
      else if (modifier === "alt") { if (alt) throw new PlatformError("UNSUPPORTED_OPTION", `duplicate modifier in "${text}"`); alt = true; }
      else if (modifier === "shift") { if (shift) throw new PlatformError("UNSUPPORTED_OPTION", `duplicate modifier in "${text}"`); shift = true; }
      else { if (meta) throw new PlatformError("UNSUPPORTED_OPTION", `duplicate modifier in "${text}"`); meta = true; }
    } else if (part !== "" && key === undefined) {
      key = part;
    } else {
      throw new PlatformError("UNSUPPORTED_OPTION", `accelerator "${text}"`);
    }
  }
  if (key === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `accelerator "${text}" names no key`);
  return { ctrl, alt, shift, meta, key };
}

/** The X11 keysym of the key: a letter is its lower-case Latin-1 keysym (the unshifted key), F1..F24, the named keys, any other single ASCII character. */
export function keysymOf(key: string): number {
  const named = NAMED.get(canonicalKey(key));
  if (named !== undefined) return named[0];
  const f = /^[fF]([0-9]{1,2})$/.exec(key);
  if (f !== null) {
    const n = Number(f[1]);
    if (n >= 1 && n <= 24) return 0xffbd + n;
  }
  if (key.length === 1) {
    const c = key.toLowerCase().charCodeAt(0);
    if (c >= 0x20 && c < 0x7f) return c;
  }
  throw new PlatformError("UNSUPPORTED_OPTION", `key "${key}"`);
}

/** The accelerator as the XDG shortcuts trigger text ("CTRL+ALT+k"; the key by its XKB name, for the portal to resolve). */
export function triggerOf(a: Accelerator): string {
  const mods = [a.ctrl ? "CTRL" : "", a.alt ? "ALT" : "", a.shift ? "SHIFT" : "", a.meta ? "LOGO" : ""].filter(m => m !== "");
  const key = NAMED.get(canonicalKey(a.key))?.[1] ?? PUNCTUATION.get(a.key) ?? (a.key.length === 1 ? a.key.toLowerCase() : a.key.toUpperCase());
  return [...mods, key].join("+");
}

/** The normal spelling of an accelerator: Ctrl+Alt+Shift+Meta in that order, then the key. */
export function normalize(a: Accelerator): string {
  return [a.ctrl ? "Ctrl" : "", a.alt ? "Alt" : "", a.shift ? "Shift" : "", a.meta ? "Meta" : "", a.key.length === 1 ? a.key.toUpperCase() : a.key]
    .filter(m => m !== "").join("+");
}
