// Android: @lapisui/clipboard over `jni` of `lith:ffi` on ClipboardManager (no permission) and LapisFileProvider
// (ContentProvider serving staged files from cacheDir/lith-shared/) for image/png clips.
//   has           ClipboardManager.getPrimaryClipDescription().hasMimeType() (never reads content)
//   read*         getPrimaryClip().getItemAt(0); readImagePng reads ContentResolver.openInputStream(uri) and transcodes non-PNG bitmaps
//   write*        ClipData.newPlainText / newHtmlText / newRawUri / ClipData.newUri (staging PNG bytes via lith:fs);
//                 `sensitive` sets android.content.extra.IS_SENSITIVE (API 33+); localOnly and expiresInMs are UNSUPPORTED_OPTION
import { jni } from "lith:ffi";
import * as fs from "lith:fs";
import type * as Contract from "../contract.d.ts";
import { PlatformError, ownBytes, type Bytes } from "@lapisui/capability-types";
import { application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  BitmapFactory, Bitmap_CompressFormat, Build_VERSION, ByteArrayOutputStream, ClipData,
  type ClipData_Item, ClipboardManager, Context, PersistableBundle, Uri,
} from "../gen/android.gen.js";

const CLIPBOARD_SERVICE = "clipboard"; // Context.CLIPBOARD_SERVICE
const LABEL = "lith";
const MIME = { text: "text/plain", html: "text/html", image: "image/*", url: "text/uri-list" } as const;
const SENSITIVE_EXTRA = "android.content.extra.IS_SENSITIVE";
const CHUNK_BYTES = 65536;
const STAGED_PREFIX = "clip-";
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

const isPng = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= PNG_MAGIC.length && PNG_MAGIC.every((b, i) => bytes[i] === b);

function concat(chunks: readonly Uint8Array[], total: number): Bytes {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

function manager(): ClipboardManager {
  using raw = systemService(CLIPBOARD_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return new ClipboardManager(raw.as("android.content.ClipboardManager"));
}

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
}

/** The first item's text, html, image or null for an empty / foreign clipboard, with every handle closed. */
async function firstItem<T>(read: (item: ClipData_Item) => T | Promise<T>): Promise<T | null> {
  using cm = manager();
  using clip = await cm.getPrimaryClip();
  if (clip === null || clip.getItemCount() < 1) return null;
  using item = clip.getItemAt(0);
  return item === null ? null : await read(item);
}

export const has: typeof Contract.has = kind => run(async () => {
  using cm = manager();
  using description = await cm.getPrimaryClipDescription();
  if (description === null) return false;
  // an html clip (ClipData.newHtmlText) is typed text/html only, yet carries the plain text readText returns
  return description.hasMimeType(MIME[kind]) || (kind === "text" && description.hasMimeType(MIME.html));
});

export const readText: typeof Contract.readText = () => run(async () => {
  const ctx = application();
  return (await firstItem(async item => {
    using text = item.getText();
    if (text !== null) return text.toString();
    using coerced = await item.coerceToText(ctx);
    return coerced?.toString() ?? "";
  })) ?? "";
});

export const readHtml: typeof Contract.readHtml = () => run(() => firstItem(item => item.getHtmlText()));

export const readImagePng: typeof Contract.readImagePng = () => run(async () => {
  if (!(await has("image"))) return null;
  const ctx = app();
  return await firstItem(async item => {
    using uri = item.getUri();
    if (uri === null) return null;
    using cr = ctx.getContentResolver();
    if (cr === null) return null;
    using stream = await cr.openInputStream(uri);
    if (stream === null) return null;
    const chunks: Uint8Array[] = [];
    let total = 0, failed = false;
    try {
      using buf = jni.box("byte[]", new Uint8Array(CHUNK_BYTES));
      for (;;) {
        const n = await stream.read(buf);
        if (n < 0) break;
        if (n === 0) continue;
        const bytes = buf.as("byte[]");
        chunks.push(n === bytes.byteLength ? bytes : bytes.slice(0, n));
        total += n;
      }
    } catch (e) { failed = true; throw e; } finally {
      if (failed) { try { await stream.close_(); } catch {} } else await stream.close_();
    }
    if (total === 0) return null;
    const raw = concat(chunks, total);
    if (isPng(raw)) return raw;
    using bmp = await BitmapFactory.decodeByteArray(raw, 0, raw.byteLength);
    if (bmp === null) return null;
    using baos = ByteArrayOutputStream.create();
    using png = Bitmap_CompressFormat.PNG;
    try {
      return (await bmp.compress(png, 100, baos)) ? ownBytes(baos.toByteArray()) : null;
    } finally { bmp.recycle(); }
  });
});

function receipt(opts: Contract.ClipboardWriteOptions | undefined): Contract.ClipboardReceipt {
  if (opts?.localOnly) throw new PlatformError("UNSUPPORTED_OPTION", "Android has no local-only clipboard mode to promise");
  if (opts?.expiresInMs !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "the Android clipboard has no expiry");
  if (opts?.sensitive && Build_VERSION.SDK_INT < 33) throw new PlatformError("UNSUPPORTED_OPTION", "EXTRA_IS_SENSITIVE needs Android 13 (API 33)");
  return { sensitive: opts?.sensitive === true, localOnly: false, expiresInMs: null };
}

async function put(clip: ClipData, sensitive: boolean): Promise<void> {
  using _clip = clip;
  using cm = manager();
  if (sensitive) {
    using description = clip.getDescription();
    using extras = PersistableBundle.create();
    extras.putBoolean(SENSITIVE_EXTRA, true);
    description?.setExtras(extras);
  }
  await cm.setPrimaryClip(clip);
}

/** Stages PNG bytes under cacheDir/lith-shared/ for LapisFileProvider and returns its content:// URI. */
async function stagePng(bytes: Uint8Array): Promise<Uri> {
  const ctx = app();
  using cacheDir = ctx.getCacheDir();
  const cachePath = cacheDir?.getPath(), pkg = ctx.getPackageName();
  if (!cachePath || !pkg) throw new PlatformError("INTERNAL", "failed to locate app cache directory");
  const root = `${cachePath}/lith-shared`, token = `${STAGED_PREFIX}${crypto.randomUUID()}`, bucket = `${root}/${token}`;
  try {
    await fs.mkdir(bucket, { recursive: true });
    await fs.writeFile(`${bucket}/.lith-meta`, "image/png\nclipboard.png\n");
    await fs.writeFile(`${bucket}/clipboard.png`, bytes);
    // Nothing revokes a staged item: only the clipboard's last two stay.
    const staged: { name: string; mtime: number }[] = [];
    for (const name of await fs.readdir(root)) {
      if (!name.startsWith(STAGED_PREFIX)) continue;
      const info = await fs.stat(`${root}/${name}`, { throwIfNoEntry: false });
      if (info !== undefined) staged.push({ name, mtime: info.mtimeMs });
    }
    if (staged.length > 2) {
      staged.sort((a, b) => b.mtime - a.mtime);
      for (let i = 2; i < staged.length; i++) await fs.rm(`${root}/${staged[i]!.name}`, { recursive: true, force: true }).catch(() => {});
    }
  } catch (e) { throw new PlatformError("INTERNAL", e); }
  const uri = Uri.parse(`content://${pkg}.lith.fileprovider/${token}/clipboard.png`);
  if (uri === null) throw new PlatformError("INTERNAL", "failed to stage clipboard image");
  return uri;
}

export const writeText: typeof Contract.writeText = (text, opts) => run(async () => {
  const applied = receipt(opts);
  const clip = ClipData.newPlainText(LABEL, text);
  if (clip === null) throw new PlatformError("INTERNAL");
  await put(clip, applied.sensitive);
  return applied;
});

export const write: typeof Contract.write = (content, opts) => run(async () => {
  const applied = receipt(opts);
  const parts = [content.text, content.html, content.url, content.imagePng].filter(p => p !== undefined).length;
  if (parts === 0) throw new PlatformError("UNSUPPORTED_OPTION");
  if (content.imagePng !== undefined) {
    if (parts > 1) throw new PlatformError("UNSUPPORTED_OPTION", "an image clip is its own content:// URI; not combined with text, html or url");
    if (content.imagePng.byteLength === 0) throw new PlatformError("UNSUPPORTED_OPTION", "imagePng is empty");
    using uri = await stagePng(content.imagePng);
    using cr = app().getContentResolver();
    if (cr === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const clip = await ClipData.newUri(cr, LABEL, uri);
    if (clip === null) throw new PlatformError("INTERNAL");
    await put(clip, applied.sensitive);
    return applied;
  }
  if (content.url !== undefined && parts > 1) throw new PlatformError("UNSUPPORTED_OPTION", "a url is its own clip (text/uri-list); not combined with text or html");
  let clip: ClipData | null;
  if (content.html !== undefined) clip = ClipData.newHtmlText(LABEL, content.text ?? plainText(content.html), content.html);
  else if (content.text !== undefined) clip = ClipData.newPlainText(LABEL, content.text);
  else {
    using uri = Uri.parse(content.url!);
    clip = uri === null ? null : ClipData.newRawUri(LABEL, uri);
  }
  if (clip === null) throw new PlatformError("INTERNAL");
  await put(clip, applied.sensitive);
  return applied;
});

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

export const clear: typeof Contract.clear = () => run(async () => {
  using cm = manager();
  await cm.clearPrimaryClip();
});
