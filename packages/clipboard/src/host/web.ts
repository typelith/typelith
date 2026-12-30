import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";

// The Web API cannot enumerate types without actually reading the clipboard.
export async function has(): Promise<null> { return null; }

function clipboard(): Clipboard {
  return globalThis.navigator?.clipboard ?? unsupported();
}

export async function readText(): Promise<string> {
  const api = clipboard();
  if (!api.readText) unsupported();
  try { return await api.readText(); }
  catch (error) { throw webError(error); }
}

async function read(type: string): Promise<Blob | null> {
  const api = clipboard();
  if (!api.read) unsupported();
  try {
    const item = (await api.read()).find(item => item.types.includes(type));
    return item ? await item.getType(type) : null;
  } catch (error) { throw webError(error); }
}

export async function readHtml() {
  return (await read("text/html"))?.text() ?? null;
}

export async function readImagePng() {
  const png = await read("image/png");
  return png ? new Uint8Array(await png.arrayBuffer()) : null;
}

function receipt(opts?: Contract.ClipboardWriteOptions): Contract.ClipboardReceipt {
  if (opts?.sensitive || opts?.localOnly || opts?.expiresInMs !== undefined) {
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  return { sensitive: false, localOnly: false, expiresInMs: null };
}

export async function writeText(text: string, opts?: Contract.ClipboardWriteOptions) {
  const applied = receipt(opts);
  const api = clipboard();
  if (!api.writeText) unsupported();
  try { await api.writeText(text); }
  catch (error) { throw webError(error); }
  return applied;
}

export async function write(content: Contract.ClipboardContent, opts?: Contract.ClipboardWriteOptions) {
  const applied = receipt(opts);
  const api = clipboard();
  if (!api.write || !globalThis.ClipboardItem) unsupported();
  // The Clipboard API takes no text/uri-list: a url travels as the plain text, and there is one plain text.
  if (content.text !== undefined && content.url !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a page cannot write both text and url");
  const data: Record<string, Blob> = {};
  const text = content.text ?? content.url;
  if (text !== undefined) data["text/plain"] = new Blob([text], { type: "text/plain" });
  if (content.html !== undefined) data["text/html"] = new Blob([content.html], { type: "text/html" });
  if (content.imagePng) data["image/png"] = new Blob([new Uint8Array(content.imagePng)], { type: "image/png" });
  if (!Object.keys(data).length) throw new PlatformError("UNSUPPORTED_OPTION");
  try { await api.write([new ClipboardItem(data)]); }
  catch (error) { throw webError(error); }
  return applied;
}

export async function clear() { await writeText(""); }

has satisfies typeof Contract.has;
readText satisfies typeof Contract.readText;
readHtml satisfies typeof Contract.readHtml;
readImagePng satisfies typeof Contract.readImagePng;
writeText satisfies typeof Contract.writeText;
write satisfies typeof Contract.write;
clear satisfies typeof Contract.clear;
