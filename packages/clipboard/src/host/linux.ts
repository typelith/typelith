// Linux: the desktop session's clipboard through the Lapis host: X11's CLIPBOARD
// selection (ICCCM, INCR for big payloads) or Wayland's data-control (ext or wlr), both in crates/lapis-host `clipboard` on a connection
// and thread of their own, so no window is needed and the Lapis text fields share the same clipboard. A session without a usable
// protocol (headless; GNOME on Wayland without Xwayland) is UNSUPPORTED_OS, never an in-process pretend clipboard.
// Honest options: `sensitive` marks the selection with the x-kde-passwordManagerHint target (clipboard managers that follow
// the convention skip it); `localOnly` is accepted, because neither selection protocol syncs between devices (a third-party sync
// tool can still read the selection); `expiresInMs` is UNSUPPORTED_OPTION: there is no native expiry, and a timer that clears
// the selection could delete what the user copied afterwards.
import type * as Contract from "../contract.d.ts";
import { PlatformError, ownBytes } from "@lapisui/capability-types";
import {
  clipboardBackend, clipboardClear, clipboardHas, clipboardRead, clipboardWrite,
  CLIPBOARD_HTML, CLIPBOARD_PNG, CLIPBOARD_TEXT, CLIPBOARD_URL, type ClipboardItems, type ClipboardKind,
} from "@lapisui/core/clipboard-runtime";

const utf8 = new TextDecoder("utf-8");

/** Runs `op` against the session's clipboard: UNSUPPORTED_OS without one, INTERNAL (the native message as cause) when it fails. */
async function system<T>(op: () => T | Promise<T>): Promise<T> {
  try {
    if (clipboardBackend() === "") throw new PlatformError("UNSUPPORTED_OS");
    return await op();
  } catch (error) {
    throw error instanceof PlatformError ? error : new PlatformError("INTERNAL", error);
  }
}

const KINDS: Record<"text" | "html" | "image" | "url", ClipboardKind> = {
  text: CLIPBOARD_TEXT, html: CLIPBOARD_HTML, image: CLIPBOARD_PNG, url: CLIPBOARD_URL,
};

export const has: typeof Contract.has = kind => system(() => clipboardHas(KINDS[kind]));

export const readText: typeof Contract.readText = () => system(async () => {
  const bytes = await clipboardRead(CLIPBOARD_TEXT);
  return bytes === null ? "" : utf8.decode(bytes);
});

export const readHtml: typeof Contract.readHtml = () => system(async () => {
  const bytes = await clipboardRead(CLIPBOARD_HTML);
  return bytes === null ? null : utf8.decode(bytes);
});

export const readImagePng: typeof Contract.readImagePng = () => system(async () => {
  const png = await clipboardRead(CLIPBOARD_PNG);
  return png === null ? null : ownBytes(png);
});

function receipt(opts: Contract.ClipboardWriteOptions | undefined): Contract.ClipboardReceipt {
  if (opts?.expiresInMs !== undefined) throw new PlatformError("UNSUPPORTED_OPTION");
  return { sensitive: opts?.sensitive === true, localOnly: opts?.localOnly === true, expiresInMs: null };
}

async function put(items: ClipboardItems, opts: Contract.ClipboardWriteOptions | undefined): Promise<Contract.ClipboardReceipt> {
  const applied = receipt(opts);
  // the selection is UTF-8: half a surrogate pair is offered as U+FFFD rather than refused
  const { text, html, url } = items;
  if (text !== undefined) items.text = text.toWellFormed();
  if (html !== undefined) items.html = html.toWellFormed();
  if (url !== undefined) items.url = url.toWellFormed();
  return system(() => {
    clipboardWrite({ ...items, sensitive: applied.sensitive });
    return applied;
  });
}

export const writeText: typeof Contract.writeText = (text, opts) => put({ text }, opts);

export const write: typeof Contract.write = (content, opts) => {
  const items: ClipboardItems = {};
  if (content.text !== undefined) items.text = content.text;
  if (content.html !== undefined) items.html = content.html;
  if (content.imagePng !== undefined) items.png = content.imagePng;
  if (content.url !== undefined) items.url = content.url;
  // Taking the selection with nothing would drop what the user has copied.
  if (Object.keys(items).length === 0) return Promise.reject(new PlatformError("UNSUPPORTED_OPTION", new Error("nothing to write; clear() empties the clipboard")));
  return put(items, opts);
};

export const clear: typeof Contract.clear = () => system(() => clipboardClear());
