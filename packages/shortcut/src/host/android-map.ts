// Pure accelerator parser for Android @lapisui/shortcut (KeyEvent.KEYCODE_* + META_*_ON).
import { PlatformError } from "@lapisui/capability-types";

export const META_SHIFT_ON = 0x1;
export const META_ALT_ON = 0x2;
export const META_CTRL_ON = 0x1000;
export const META_META_ON = 0x10000;

const MODIFIERS: Readonly<Record<string, number>> = {
  ctrl: META_CTRL_ON,
  control: META_CTRL_ON,
  alt: META_ALT_ON,
  shift: META_SHIFT_ON,
  meta: META_META_ON,
  cmd: META_META_ON,
  command: META_META_ON,
  super: META_META_ON,
};

const SPECIAL_KEYS: Readonly<Record<string, number>> = {
  space: 62, // KEYCODE_SPACE
  enter: 66, // KEYCODE_ENTER
  return: 66,
  tab: 61, // KEYCODE_TAB
  escape: 111, // KEYCODE_ESCAPE
  esc: 111,
  backspace: 67, // KEYCODE_DEL
  delete: 112, // KEYCODE_FORWARD_DEL
  arrowup: 19,
  up: 19,
  arrowdown: 20,
  down: 20,
  arrowleft: 21,
  left: 21,
  arrowright: 22,
  right: 22,
  home: 122,
  end: 123,
  pageup: 92,
  pagedown: 93,
  slash: 76,
  "/": 76,
  minus: 69,
  "-": 69,
  equal: 70,
  "=": 70,
  comma: 55,
  ",": 55,
  period: 56,
  ".": 56,
  semicolon: 74,
  ";": 74,
  "[": 71,
  "]": 72,
  "\\": 73,
  "`": 68,
};

export interface ParsedAndroidShortcut {
  readonly keyCode: number;
  readonly metaState: number;
}

export function parseAndroidAccelerator(accelerator: string): ParsedAndroidShortcut {
  const parts = accelerator.split("+").map(p => p.trim().toLowerCase());
  if (parts.length === 0 || parts.some(p => p.length === 0)) {
    throw new PlatformError("UNSUPPORTED_OPTION", `invalid shortcut accelerator "${accelerator}"`);
  }
  const key = parts.pop()!;
  if (MODIFIERS[key] !== undefined) {
    throw new PlatformError("UNSUPPORTED_OPTION", `shortcut "${accelerator}" is missing a non-modifier key`);
  }
  let metaState = 0;
  for (const mod of parts) {
    const bit = MODIFIERS[mod];
    if (bit === undefined || (metaState & bit) !== 0) {
      throw new PlatformError("UNSUPPORTED_OPTION", `invalid or duplicate modifier "${mod}" in "${accelerator}"`);
    }
    metaState |= bit;
  }

  let keyCode: number | undefined;
  if (key.length === 1) {
    const c = key.charCodeAt(0);
    if (c >= 97 && c <= 122) keyCode = 29 + (c - 97); // KEYCODE_A (29) .. KEYCODE_Z (54)
    else if (c >= 48 && c <= 57) keyCode = 7 + (c - 48); // KEYCODE_0 (7) .. KEYCODE_9 (16)
    else keyCode = SPECIAL_KEYS[key];
  } else if (/^f([1-9]|1[0-2])$/.test(key)) {
    keyCode = 130 + Number(key.slice(1)); // KEYCODE_F1 (131) .. KEYCODE_F12 (142)
  } else {
    keyCode = SPECIAL_KEYS[key];
  }

  if (keyCode === undefined) {
    throw new PlatformError("UNSUPPORTED_OPTION", `unsupported shortcut key "${key}"`);
  }
  return { keyCode, metaState };
}
