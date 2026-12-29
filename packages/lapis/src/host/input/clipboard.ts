// The system clipboard of the desktop session: the Lapis host's backend (crates/lapis-host `clipboard`: X11 CLIPBOARD,
// Wayland ext-data-control) as plain functions. `@lapisui/clipboard` is its public face; nothing here needs a window.
import { clipboardOffers, clipboardReadKind, createLapisHost, type LapisCompositor } from "lith:native:lapis";

// The clipboard backend is process-wide state of lapis-host: a compositor of its own serves these calls, so that importing them
// pulls in neither the UI runtime nor a window.
let host: LapisCompositor | undefined;
function getNativeHost(): LapisCompositor {
  return host ??= createLapisHost();
}

/** The kinds a read or `has` asks for (the numbers of the native side). */
export const CLIPBOARD_TEXT = 0;
export const CLIPBOARD_HTML = 1;
export const CLIPBOARD_PNG = 2;
export const CLIPBOARD_URL = 3;
export type ClipboardKind = 0 | 1 | 2 | 3;

export interface ClipboardItems {
  text?: string;
  html?: string;
  png?: Uint8Array;
  url?: string;
  /** Marks the selection as a secret: clipboard managers are asked not to record it (x-kde-passwordManagerHint). */
  sensitive?: boolean;
}

const SENSITIVE = 1, HAS_TEXT = 2, HAS_HTML = 4, HAS_PNG = 8, HAS_URL = 16;
const none = new Uint8Array(0);

/** "x11" or "wayland"; "" when this session has no system clipboard (headless, or no usable protocol). */
export function clipboardBackend(): string {
  return getNativeHost().clipboardBackend();
}
/** The program that owns the selection answers, or fails to in time (it settles within seconds); the caller's thread goes on. */
export function clipboardHas(kind: ClipboardKind): Promise<boolean> {
  return clipboardOffers(kind);
}
/** The bytes of `kind` (UTF-8 for text, html and url; PNG file bytes), null when the selection does not offer it. */
export async function clipboardRead(kind: ClipboardKind): Promise<Uint8Array | null> {
  return (await clipboardReadKind(kind)) ?? null;
}
/** Becomes the owner of the selection offering exactly `items`. */
export function clipboardWrite(items: ClipboardItems): void {
  const flags = (items.sensitive ? SENSITIVE : 0) | (items.text !== undefined ? HAS_TEXT : 0) | (items.html !== undefined ? HAS_HTML : 0)
    | (items.png !== undefined ? HAS_PNG : 0) | (items.url !== undefined ? HAS_URL : 0);
  getNativeHost().clipboardWriteAll(items.text ?? "", items.html ?? "", items.png ?? none, items.url ?? "", flags);
}
/** Whether the selection is still what this process wrote last. On X11 and Wayland it goes when the process does. */
export function clipboardOwned(): boolean {
  return getNativeHost().clipboardOwned();
}
export function clipboardClear(): void {
  getNativeHost().clipboardClear();
}
