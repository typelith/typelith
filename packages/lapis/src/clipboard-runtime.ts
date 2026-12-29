// Narrow, non-user-facing entry for @lapisui/clipboard's Linux host (same pattern as ./window-runtime): the system clipboard
// functions of the Lapis host and nothing else. Not part of the public Lapis API.
export { clipboardBackend, clipboardHas, clipboardRead, clipboardWrite, clipboardOwned, clipboardClear, CLIPBOARD_TEXT, CLIPBOARD_HTML, CLIPBOARD_PNG, CLIPBOARD_URL } from './host/input/clipboard.js';
export type { ClipboardKind, ClipboardItems } from './host/input/clipboard.js';
