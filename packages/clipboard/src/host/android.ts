// Android: @lapisui/clipboard over the real JNI bridge (@typelith/bindgen-android) on ClipboardManager (Context.getSystemService
// through bindgen's `--cast`; no permission) and LapisFileProvider for image/png clips.
//   has           ClipboardManager.getPrimaryClipDescription().hasMimeType() (never reads content)
//   read*         getPrimaryClip().getItemAt(0); readImagePng reads ContentResolver.openInputStream(uri) and transcodes non-PNG bitmaps
//   write*        ClipData.newPlainText / newHtmlText / newRawUri / ClipData.newUri (via LapisFileProvider.stageBytes for imagePng);
//                 `sensitive` sets android.content.extra.IS_SENSITIVE (API 33+); localOnly and expiresInMs are UNSUPPORTED_OPTION
import type * as Contract from "../contract.d.ts";
import { PlatformError, closeOwned, ownBytes, type Bytes } from "@lapisui/capability-types";
import { BitmapFactory, Build_VERSION, ByteArrayOutputStream, ClipData, ClipData_Item, ClipboardManager, LapisFileProvider, PersistableBundle, Uri } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";

const CLIPBOARD_SERVICE = "clipboard"; // Context.CLIPBOARD_SERVICE
const LABEL = "lith";
const MIME = { text: "text/plain", html: "text/html", image: "image/*", url: "text/uri-list" } as const;
const SENSITIVE_EXTRA = "android.content.extra.IS_SENSITIVE";
const CHUNK_BYTES = 65536;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function isPng(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_MAGIC.length) return false;
  for (let i = 0; i < PNG_MAGIC.length; i++) if (bytes[i] !== PNG_MAGIC[i]) return false;
  return true;
}

function concat(chunks: readonly Uint8Array[], total: number): Bytes {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

function manager(): ClipboardManager {
  const cm = applicationContext().getSystemService(CLIPBOARD_SERVICE);
  if (cm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return cm;
}

/** The first item's text, html, image or null for an empty / foreign clipboard, with every handle closed. */
function firstItem<T>(read: (item: ClipData_Item) => T): T | null {
  const cm = manager();
  try {
    const clip = cm.getPrimaryClip();
    if (clip === undefined) return null;
    try {
      if (clip.getItemCount() < 1) return null;
      const item = clip.getItemAt(0);
      if (item === undefined) return null;
      try { return read(item); } finally { void item.close(); }
    } finally {
      void clip.close();
    }
  } finally {
    void cm.close();
  }
}

export const has: typeof Contract.has = async (kind) => {
  const cm = manager();
  try {
    const description = cm.getPrimaryClipDescription();
    if (description === undefined) return false;
    // an html clip (ClipData.newHtmlText) is typed text/html only, yet carries the plain text readText returns
    try { return description.hasMimeType(MIME[kind]) || (kind === "text" && description.hasMimeType(MIME.html)); } finally { void description.close(); }
  } finally {
    void cm.close();
  }
};

export const readText: typeof Contract.readText = async () => {
  const app = applicationContext();
  return firstItem(item => item.getText() ?? item.coerceToText(app) ?? "") ?? "";
};

export const readHtml: typeof Contract.readHtml = async () => firstItem(item => item.getHtmlText() ?? null);

export const readImagePng: typeof Contract.readImagePng = async () => {
  if (!(await has("image"))) return null;
  const app = applicationContext();
  return firstItem(item => {
    const uri = item.getUri();
    if (uri === undefined) return null;
    const cr = app.getContentResolver();
    if (cr === undefined) { void uri.close(); return null; }
    try {
      const stream = cr.openInputStream(uri);
      if (stream === undefined) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      let failed = false;
      try {
        for (;;) {
          const part = LapisFileProvider.readChunk(stream, CHUNK_BYTES);
          if (part === undefined || part.byteLength === 0) break;
          chunks.push(part);
          total += part.byteLength;
        }
      } catch (e) {
        failed = true;
        throw e;
      } finally {
        if (failed) {
          try { closeOwned(stream); } catch {}
        } else {
          closeOwned(stream);
        }
      }
      if (total === 0) return null;
      const raw = concat(chunks, total);
      if (isPng(raw)) return raw;
      const bmp = BitmapFactory.decodeByteArray(raw, 0, raw.byteLength);
      if (bmp === undefined) return null;
      const baos = ByteArrayOutputStream.init();
      try {
        if (!bmp.compress({ kind: "PNG" }, 100, baos)) return null;
        return ownBytes(baos.toByteArray());
      } finally {
        bmp.recycle();
        void bmp.close();
        void baos.close();
      }
    } finally {
      void cr.close();
      void uri.close();
    }
  });
};

function receipt(opts: Contract.ClipboardWriteOptions | undefined): Contract.ClipboardReceipt {
  if (opts?.localOnly) throw new PlatformError("UNSUPPORTED_OPTION", "Android has no local-only clipboard mode to promise");
  if (opts?.expiresInMs !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "the Android clipboard has no expiry");
  if (opts?.sensitive && Build_VERSION.SDK_INT() < 33) throw new PlatformError("UNSUPPORTED_OPTION", "EXTRA_IS_SENSITIVE needs Android 13 (API 33)");
  return { sensitive: opts?.sensitive === true, localOnly: false, expiresInMs: null };
}

function put(clip: ClipData, sensitive: boolean): void {
  const cm = manager();
  try {
    if (sensitive) {
      const description = clip.getDescription();
      const extras = PersistableBundle.init();
      try {
        extras.putBoolean(SENSITIVE_EXTRA, true);
        description?.setExtras(extras);
      } finally {
        void extras.close();
        void description?.close();
      }
    }
    cm.setPrimaryClip(clip);
  } finally {
    void cm.close();
    void clip.close();
  }
}

export const writeText: typeof Contract.writeText = async (text, opts) => {
  const applied = receipt(opts);
  applicationContext(); // the ClipData factories below are Java statics: the bridge must be installed before the first one
  const clip = ClipData.newPlainText(LABEL, text);
  if (clip === undefined) throw new PlatformError("INTERNAL");
  put(clip, applied.sensitive);
  return applied;
};

export const write: typeof Contract.write = async (content, opts) => {
  const applied = receipt(opts);
  applicationContext(); // as in writeText
  const parts = [content.text, content.html, content.url, content.imagePng].filter(p => p !== undefined).length;
  if (parts === 0) throw new PlatformError("UNSUPPORTED_OPTION");
  if (content.imagePng !== undefined) {
    if (parts > 1) throw new PlatformError("UNSUPPORTED_OPTION", "an image clip is its own content:// URI; not combined with text, html or url");
    if (content.imagePng.byteLength === 0) throw new PlatformError("UNSUPPORTED_OPTION", "imagePng is empty");
    const app = applicationContext();
    const uri = LapisFileProvider.stageBytes(app, "clipboard.png", "image/png", content.imagePng);
    if (uri === undefined) throw new PlatformError("INTERNAL", "failed to stage clipboard image");
    const cr = app.getContentResolver();
    try {
      if (cr === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
      const clip = ClipData.newUri(cr, LABEL, uri);
      if (clip === undefined) throw new PlatformError("INTERNAL");
      put(clip, applied.sensitive);
      return applied;
    } finally {
      void cr?.close();
      void uri.close();
    }
  }
  if (content.url !== undefined && parts > 1) throw new PlatformError("UNSUPPORTED_OPTION", "a url is its own clip (text/uri-list); not combined with text or html");
  let clip: ClipData | undefined;
  if (content.html !== undefined) clip = ClipData.newHtmlText(LABEL, content.text ?? plainText(content.html), content.html);
  else if (content.text !== undefined) clip = ClipData.newPlainText(LABEL, content.text);
  else {
    const uri = Uri.parse(content.url!);
    try { clip = uri === undefined ? undefined : ClipData.newRawUri(LABEL, uri); } finally { void uri?.close(); }
  }
  if (clip === undefined) throw new PlatformError("INTERNAL");
  put(clip, applied.sensitive);
  return applied;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };
/** The text of an HTML fragment, for those who paste no HTML: blocks end their lines, and style and script are not text. */
function plainText(html: string): string {
  return html
    .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (all, group) => {
      const name = String(group);
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .trim();
}

export const clear: typeof Contract.clear = async () => {
  const cm = manager();
  try { cm.clearPrimaryClip(); } finally { void cm.close(); }
};
