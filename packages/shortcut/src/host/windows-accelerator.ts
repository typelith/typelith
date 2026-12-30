// Maps a parsed Accelerator (shared ./accel.ts) onto Win32 RegisterHotKey modifiers and virtual-key codes.
// Meta is the Windows key (MOD_WIN). Keys: letters, digits, F1–F24, Space and the named keys below; anything else
// is UNSUPPORTED_OPTION (never a guessed key code).
import { PlatformError } from "@lapisui/capability-types";
import { canonicalKey, normalize, parseAccelerator as parseSharedAccelerator } from "./accel.js";

export interface Hotkey {
  /** MOD_ALT | MOD_CONTROL | MOD_SHIFT | MOD_WIN (MOD_NOREPEAT is added at registration). */
  modifiers: number;
  vk: number;
  /** Normalized: modifiers in Ctrl, Alt, Shift, Meta order, then the key. */
  accelerator: string;
}

const NAMED: ReadonlyMap<string, readonly [string, number]> = new Map<string, readonly [string, number]>([
  ["space", ["Space", 0x20]], ["enter", ["Enter", 0x0d]], ["tab", ["Tab", 0x09]], ["escape", ["Escape", 0x1b]],
  ["backspace", ["Backspace", 0x08]], ["delete", ["Delete", 0x2e]], ["insert", ["Insert", 0x2d]],
  ["home", ["Home", 0x24]], ["end", ["End", 0x23]], ["pageup", ["PageUp", 0x21]], ["pagedown", ["PageDown", 0x22]],
  ["arrowleft", ["ArrowLeft", 0x25]], ["arrowup", ["ArrowUp", 0x26]], ["arrowright", ["ArrowRight", 0x27]],
  ["arrowdown", ["ArrowDown", 0x28]], ["printscreen", ["PrintScreen", 0x2c]], ["pause", ["Pause", 0x13]],
  ["mediaplaypause", ["MediaPlayPause", 0xb3]], ["mediatracknext", ["MediaTrackNext", 0xb0]],
  ["mediatrackprevious", ["MediaTrackPrevious", 0xb1]], ["mediastop", ["MediaStop", 0xb2]],
  ["audiovolumemute", ["AudioVolumeMute", 0xad]], ["audiovolumedown", ["AudioVolumeDown", 0xae]],
  ["audiovolumeup", ["AudioVolumeUp", 0xaf]],
]);

function key(name: string): readonly [string, number] | undefined {
  const canonical = canonicalKey(name), lower = canonical === " " ? "space" : canonical;
  const named = NAMED.get(lower);
  if (named !== undefined) return named;
  if (/^[a-z]$/.test(lower)) return [lower.toUpperCase(), lower.toUpperCase().charCodeAt(0)];
  if (/^[0-9]$/.test(lower)) return [lower, lower.charCodeAt(0)];
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower);
  if (f !== null) return ["F" + f[1]!, 0x6f + Number(f[1])];
  return undefined;
}

export function parseAccelerator(accelerator: string): Hotkey {
  const parsed = parseSharedAccelerator(accelerator);
  const k = key(parsed.key);
  if (k === undefined) throw new PlatformError("UNSUPPORTED_OPTION", new Error("accelerator: unknown key " + JSON.stringify(parsed.key)));
  const modifiers = (parsed.alt ? 1 : 0) | (parsed.ctrl ? 2 : 0) | (parsed.shift ? 4 : 0) | (parsed.meta ? 8 : 0);
  return { modifiers, vk: k[1], accelerator: normalize({ ...parsed, key: k[0] }) };
}
