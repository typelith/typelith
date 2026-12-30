// Windows: the Win32 clipboard (user32 OpenClipboard / GetClipboardData / SetClipboardData), bound by
// ../gen/windows.gen.ts (`lith bindgen winmd` of Windows.Win32.winmd, roots in ../../bindgen/windows/win32.roots).
//
// - Text is CF_UNICODETEXT; HTML is the registered "HTML Format" (CF_HTML: UTF-8 with a byte-offset header, read back as
//   its fragment); images are the registered "PNG" format, falling back to CF_DIBV5 / CF_DIB converted to PNG on read;
//   URLs are "UniformResourceLocatorW" plus CF_UNICODETEXT.
// - `sensitive` writes the formats Windows documents for clipboard managers and history: ExcludeClipboardContentFrom-
//   MonitorProcessing, CanIncludeInClipboardHistory = 0 and CanUploadToCloudClipboard = 0 (the Win+V history and cloud
//   sync honour them; the WinRT IsAllowedInHistory option writes the same formats). `localOnly` writes
//   CanUploadToCloudClipboard = 0. `expiresInMs` has no Windows equivalent: UNSUPPORTED_OPTION (never a timer that could
//   clear what the user copied later).
// - Each operation opens the clipboard with its own message-only window, destroyed right after: the program never stays
//   the clipboard owner with no message pump (EmptyClipboard of another program sends the owner WM_DESTROYCLIPBOARD).
//   Data placed without delayed rendering stays on the clipboard after the owner window is gone.
import type * as Contract from "../contract.d.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { fromWide, lastError, wide, writeU32 } from "@typelith/bindgen-windows/win32";
import { toBuffer } from "lith:ffi";
import {
  CF_DIB, CF_DIBV5, CF_UNICODETEXT, CloseClipboard, CreateWindowExW, DestroyWindow, EmptyClipboard, GMEM_MOVEABLE,
  GetClipboardData, GlobalAlloc, GlobalFree, GlobalLock, GlobalSize, GlobalUnlock, IsClipboardFormatAvailable,
  OpenClipboard, RegisterClipboardFormatW, SetClipboardData, Sleep,
} from "../gen/windows.gen.js";
import { cfHtml, cfHtmlFragment } from "./windows-html.js";
import { dibToPng } from "./windows-png.js";

const HWND_MESSAGE = (1n << 64n) - 3n;
const STATIC = wide("STATIC");

function registered(name: string): number {
  const id = RegisterClipboardFormatW(wide(name));
  if (id === 0) throw new PlatformError("INTERNAL", new Error("RegisterClipboardFormatW(" + name + ") failed: error " + String(lastError())));
  return id;
}

let formats: { html: number; png: number; url: number; exclude: number; history: number; cloud: number } | null = null;
function format(): NonNullable<typeof formats> {
  formats ??= {
    html: registered("HTML Format"),
    png: registered("PNG"),
    url: registered("UniformResourceLocatorW"),
    exclude: registered("ExcludeClipboardContentFromMonitorProcessing"),
    history: registered("CanIncludeInClipboardHistory"),
    cloud: registered("CanUploadToCloudClipboard"),
  };
  return formats;
}

/** Runs `body` with the clipboard open (retrying while another program holds it), then closes it. */
function withClipboard<T>(body: () => T): T {
  const hwnd = CreateWindowExW(0, STATIC, 0n, 0, 0, 0, 0, 0, HWND_MESSAGE, 0n, 0n, 0n);
  if (hwnd === 0n) throw new PlatformError("INTERNAL", new Error("CreateWindowExW failed: error " + String(lastError())));
  try {
    let opened = false;
    for (let attempt = 0; attempt < 20 && !opened; attempt++) {
      opened = OpenClipboard(hwnd) !== 0;
      if (!opened) Sleep(10);
    }
    if (!opened) throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("OpenClipboard: the clipboard stays open in another program"));
    try {
      return body();
    } finally {
      CloseClipboard();
    }
  } finally {
    DestroyWindow(hwnd);
  }
}

/** The bytes of clipboard format `id` (the clipboard is open), or null when it is absent. */
function data(id: number): Bytes | null {
  const handle = GetClipboardData(id);
  if (handle === 0n) return null;
  const size = Number(GlobalSize(handle));
  const pointer = GlobalLock(handle);
  if (pointer === 0n) return null;
  try {
    return ownBytes(toBuffer(pointer, size));
  } finally {
    GlobalUnlock(handle);
  }
}

/** Places `bytes` as format `id` (the clipboard is open and emptied); the system owns the memory afterwards. */
function put(id: number, bytes: Uint8Array): void {
  const handle = GlobalAlloc(GMEM_MOVEABLE, Math.max(bytes.length, 1));
  if (handle === 0n) throw new PlatformError("TOO_LARGE", new Error("GlobalAlloc failed: error " + String(lastError())));
  const pointer = GlobalLock(handle);
  if (pointer === 0n) {
    const code = lastError();
    GlobalFree(handle);
    throw new PlatformError("INTERNAL", new Error("GlobalLock failed: error " + String(code)));
  }
  try {
    try { toBuffer(pointer, bytes.length, false).set(bytes); }
    finally { GlobalUnlock(handle); }
    if (SetClipboardData(id, handle) === 0n)
      throw new PlatformError("INTERNAL", new Error("SetClipboardData failed: error " + String(lastError())));
  } catch (error) {
    GlobalFree(handle);
    throw error;
  }
}

function dword(value: number): Uint8Array {
  const out = new Uint8Array(4);
  writeU32(out, 0, value);
  return out;
}

function receiptOf(opts: Contract.ClipboardWriteOptions | undefined): Contract.ClipboardReceipt {
  if (opts?.expiresInMs !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", new Error("expiresInMs: Windows has no clipboard expiry"));
  return { sensitive: opts?.sensitive === true, localOnly: opts?.localOnly === true || opts?.sensitive === true, expiresInMs: null };
}

function writeAll(content: Contract.ClipboardContent, opts: Contract.ClipboardWriteOptions | undefined): Contract.ClipboardReceipt {
  const receipt = receiptOf(opts);
  if (content.text === undefined && content.html === undefined && content.imagePng === undefined && content.url === undefined) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("nothing to write; clear() empties the clipboard"));
  }
  const f = format();
  withClipboard(() => {
    if (EmptyClipboard() === 0) throw new PlatformError("INTERNAL", new Error("EmptyClipboard failed: error " + String(lastError())));
    // the marks go first: a write that fails half way leaves no unmarked secret
    if (receipt.sensitive) {
      put(f.exclude, dword(0));
      put(f.history, dword(0));
    }
    if (receipt.localOnly) put(f.cloud, dword(0));
    const text = content.text ?? content.url;
    if (text !== undefined) put(CF_UNICODETEXT, wide(text));
    if (content.html !== undefined) put(f.html, cfHtml(content.html));
    if (content.url !== undefined) put(f.url, wide(content.url));
    if (content.imagePng !== undefined) put(f.png, content.imagePng);
  });
  return receipt;
}

export const has: typeof Contract.has = async (kind) => {
  const f = format();
  switch (kind) {
    case "text": return IsClipboardFormatAvailable(CF_UNICODETEXT) !== 0;
    case "html": return IsClipboardFormatAvailable(f.html) !== 0;
    case "url": return IsClipboardFormatAvailable(f.url) !== 0;
    case "image":
      return IsClipboardFormatAvailable(f.png) !== 0 || IsClipboardFormatAvailable(CF_DIBV5) !== 0 || IsClipboardFormatAvailable(CF_DIB) !== 0;
  }
};

export const readText: typeof Contract.readText = async () => withClipboard(() => {
  const bytes = data(CF_UNICODETEXT);
  if (bytes === null) return "";
  let units = 0;
  while (units * 2 + 1 < bytes.length && (bytes[units * 2]! | bytes[units * 2 + 1]!) !== 0) units++;
  return fromWide(bytes, units);
});

export const readHtml: typeof Contract.readHtml = async () => withClipboard(() => {
  const bytes = data(format().html);
  return bytes === null ? null : cfHtmlFragment(bytes);
});

export const readImagePng: typeof Contract.readImagePng = async () => {
  // the bytes are copied out: compressing a bitmap takes long enough to keep other programs from the clipboard
  const [png, dib] = withClipboard(() => {
    const png = data(format().png);
    return [png, png === null ? data(CF_DIBV5) ?? data(CF_DIB) : null] as const;
  });
  return png ?? (dib === null ? null : dibToPng(dib));
};

export const writeText: typeof Contract.writeText = async (text, opts) => writeAll({ text }, opts);

export const write: typeof Contract.write = async (content, opts) => writeAll(content, opts);

export const clear: typeof Contract.clear = async () => {
  withClipboard(() => {
    if (EmptyClipboard() === 0) throw new PlatformError("INTERNAL", new Error("EmptyClipboard failed: error " + String(lastError())));
  });
};
