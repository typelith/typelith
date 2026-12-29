import { ListenerMaskBit, newEvent } from "../protocol/dispatch.js";
import { slotOf } from "../protocol/segments.js";
import type { ImageSource } from "../../graphics/assets.js";
import { ImageQueue } from "./image-queue.js";
import { requestAnimationFrame } from "../window/raf.js";
// Image caches and the frame callback belong to the TS session.
import { getNativeHost, getNativeSession } from "../native/native.js";
import * as D from "../native/session.js";
import * as I from "../input/input.js";

/** Called by generated code at startup (when the program has <img>): installs the loader that runs at the start of the next frame. */
export function registerImages(): void {
  getNativeSession().processImages = processImages;
}

function cache(): Map<string, number> { return getNativeSession().imageCache; }

/** Records of displayed images (used by reloadImages and by variant switching). */
export class ImageBook {
  /** src to the nodes showing it */
  readonly users = new Map<string, Set<number>>();
  readonly revisions = new Map<string, string>();
  readonly loads = new ImageQueue<Uint8Array>(readBlob, () => {}, tick => requestAnimationFrame(tick));
  nextBlob = 0;
  readonly blobs = new Map<string, PendingBlob>();
  readonly blobKeys = new WeakMap<Blob, string>();
  /** Decoded Blobs no element shows. The next processImages lets go of those still unused. */
  readonly idle = new Map<string, string>();
  /** src → cache key, including current density and appearance for assets. */
  readonly shown = new Map<string, string>();
  /** Screen scale and color scheme at the last variant choice ("" = not chosen yet) */
  env = "";
}

function book(): ImageBook {
  const session = getNativeSession();
  return session.images ?? (session.images = new ImageBook());
}

// Track pending and displayed users together, including subtree removals.
function noteUser(src: string, node: number): void {
  const session = getNativeSession(), slot = slotOf(node);
  if (session.imageSourcesBySlot[slot] === src) return;
  session.clearImage(node);
  session.imageSourcesBySlot[slot] = src;
  const users = book().users;
  let nodes = users.get(src);
  if (!nodes) {
    nodes = new Set<number>();
    users.set(src, nodes);
  }
  nodes.add(node);
}

class PendingBlob {
  data: Uint8Array | "reading" | "submitted" | undefined = "reading";
  cancel: (() => void) | undefined;
  constructor(readonly loaderKey: string | undefined) {}
}

async function readBlob(blob: Blob): Promise<Uint8Array> {
  // Bound even lazy file-backed Blobs. Read failures use the error-event path.
  const limit = 32 * 1024 * 1024;
  const bytes = await blob.slice(0, limit + 1).bytes();
  if (bytes.length > limit) throw new RangeError("lapis: image exceeds 32 MiB");
  return bytes;
}

export function imageAddress(node: number, source: ImageSource | undefined): string | null {
  const session = getNativeSession();
  if (source === undefined) return null;
  if (typeof source === "string") {
    if (session.imageSourcesBySlot[slotOf(node)] !== source) session.clearImage(node);
    return source;
  }
  const b = book();
  let src: string;
  if (source instanceof Blob) {
    src = b.blobKeys.get(source) ?? "blob:lapis/" + (++b.nextBlob);
    b.blobKeys.set(source, src);
  } else src = "blob:lapis/load/" + source.key;
  noteUser(src, node);
  if (D.getAttribute(node, "src") === src && session.compositor.imageState(node) === 3) {
    session.compositor.markImagePending(node);
  }
  if (b.blobs.has(src) || cache().has(src)) {
    if (!(source instanceof Blob)) b.loads.touch(source.key);
    return src;
  }
  const pending = new PendingBlob(source instanceof Blob ? undefined : source.key);
  b.blobs.set(src, pending);
  const ready = (bytes: Uint8Array | undefined): void => {
    if (b.blobs.get(src) !== pending) return;
    pending.data = bytes;
    session.requestFrame();
  };
  if (source instanceof Blob) void readBlob(source).then(ready, () => ready(undefined));
  else pending.cancel = b.loads.request(source, ready);
  return src;
}

function keyOf(src: string): string {
  if (!src.startsWith("asset://")) return src;
  const b = book();
  if (!b.revisions.has(src)) b.revisions.set(src, getNativeHost().assetRevision(src));
  return src + " " + b.env;
}

/** Called from the isolate hot-reload port, never from a file watcher in Lapis. */
export function refreshAssetRevisions(): void {
  const b = getNativeSession().images;
  if (b === undefined) return;
  const changed: string[] = [];
  for (const [uri, previous] of b.revisions) {
    const revision = getNativeHost().assetRevision(uri);
    if (revision !== previous) {
      b.revisions.set(uri, revision);
      changed.push(uri);
    }
  }
  if (changed.length > 0) reloadImages(changed);
}

function refreshVariants(): void {
  const b = book();
  const env = String(D.screenScale()) + (getNativeHost().isDark() ? " dark" : " light");
  if (b.env === env) return;
  b.env = env;
  reloadImages(["/"]);
}

/** Invalidate only the selected static URIs. "/" refreshes every static image. */
export function reloadImages(uris: string[]): number {
  const b = book();
  let n = 0;
  for (const [src, list] of b.users) {
    if (!src.startsWith("asset://") || (uris.indexOf("/") < 0 && uris.indexOf(src) < 0)) continue;
    const key = b.shown.get(src);
    if (key !== undefined) {
      cache().delete(key);
      getNativeHost().discardImage(key);
      b.shown.delete(src);
    }
    for (const h of list) {
      if (!D.isValid(h) || D.kindOf(h) !== 6 || D.getAttribute(h, "src") !== src) continue;
      getNativeHost().markImagePending(h);
      n++;
    }
  }
  return n;
}

function pollImage(src: string, key: string): number {
  if (src.startsWith("asset://") || src.startsWith("native://")) return getNativeHost().pollImage(key, src);
  if (src.startsWith("blob:")) {
    // The native method copies a managed byte array on entry. Transfer only
    // once when a worker is available, then poll by key until adoption.
    const pending = book().blobs.get(src);
    if (!pending || pending.data === undefined) return 0;
    const data = pending.data;
    if (data === "reading") return -1;
    const status = getNativeHost().pollImage(key, src);
    if (status !== -2) return status;
    if (data === "submitted") return 0;
    pending.data = "submitted";
    return getNativeHost().submitBlobImage(key, data);
  }
  if (src.startsWith("data:")) return loadData(src);
  if (src.startsWith("http:") || src.startsWith("https:")) return refuseRemote(src);
  return 0;
}

const warnedRemote = new Set<string>();
function refuseRemote(src: string): number {
  if (!warnedRemote.has(src)) {
    warnedRemote.add(src);
    console.error("lapis: <Image src=" + JSON.stringify(src) + "> is a network URL; fetch it and pass the response Blob to Image");
  }
  return 0;
}

/** Loads pending image elements (each once, in src change order), then dispatches load / error in one batch. */
export function processImages(): void {
  refreshVariants();
  getNativeHost().reapImages();
  const pending = getNativeHost().pendingImages();
  if (pending.length > 0) loadPending(pending);
  releaseIdle();
}

function releaseIdle(): void {
  const b = getNativeSession().images;
  if (b === undefined || b.idle.size === 0) return;
  for (const [src, key] of b.idle) {
    if (b.users.has(src)) continue;
    const id = cache().get(key);
    cache().delete(key);
    b.shown.delete(src);
    getNativeHost().discardImage(key);
    if (id !== undefined) getNativeHost().holdImage(id, false);
  }
  b.idle.clear();
}

function loadPending(pending: number[]): void {
  const hs = new Set(pending);
  const polled = new Map<string, number>();
  getNativeHost().clearPendingImages();
  const fired: number[] = [];
  const kinds: number[] = [];
  const c = cache();
  for (const h of hs) {
    if (!D.isValid(h) || D.kindOf(h) !== 6) continue;
    const session = getNativeSession();
    const src = D.getAttribute(h, "src");
    if (src === null) continue;
    noteUser(src, h);
    const key = keyOf(src), b = book();
    b.shown.set(src, key);
    let id = c.get(key);
    if (id === undefined || !getNativeHost().imageValid(id)) {
      id = polled.get(key);
      if (id === undefined) {
        id = pollImage(src, key);
        polled.set(key, id);
      }
      if (id < 0) {
        // Only a decoded replacement waiting for quota may need its own old pixels.
        if (id === -3) getNativeHost().setImage(h, 0, 1);
        getNativeHost().markImagePending(h);
        continue;
      }
      const blob = b.blobs.get(src);
      if (blob) {
        if (!id && blob.loaderKey !== undefined) b.loads.forget(blob.loaderKey);
        b.blobs.delete(src);
      }
      if (id !== 0) {
        c.set(key, id);
        if (key.startsWith("blob:")) getNativeHost().holdImage(id, true);
      }
      else {
        c.delete(key);
        // A failed element must not pin a later request's pixels or keep it alive.
        if (src.startsWith("blob:")) session.clearImage(h);
      }
    }
    getNativeHost().setImage(h, id, id !== 0 ? (2) : (3));
    fired.push(h);
    kinds.push(id !== 0 ? ListenerMaskBit.Load : ListenerMaskBit.Error);
  }
  for (let k = 0; k < fired.length; k++) {
    const h = fired[k]!;
    if (D.isValid(h)) I.dispatchEvent(kinds[k]!, newEvent(kinds[k]!, h, I.inputState().time, 0), false);
  }
}

/** State of an image element: "none" (no src), "loading" (src changed, loads next frame), "loaded", "error"; "" if not an image element. */
export function imageState(node: number): string {
  let s = -1;
  if (D.isValid(node)) {
    const v: number = getNativeHost().imageState(node);
    s = v;
  }
  return s === 0 ? "none" : s === 1 ? "loading" : s === 2 ? "loaded" : s === 3 ? "error" : "";
}

/** Test: reason code of the last decode failure (1 unknown format, 1xx file read, 1x PNG, 2x JPEG). */
export function imageError(): number {
  return getNativeHost().imageError();
}

/** Test: decodes an image (not attached to a node or given to the compositor); returns the image id (0 = failed, see imageError). */
export function decodeImage(src: string): number {
  return Math.max(0, src.startsWith("data:") ? loadData(src) : loadFile(src));
}

function loadData(src: string): number {
  return getNativeHost().imageLoadData(src);
}
function loadFile(src: string): number {
  return getNativeHost().imageLoadFile(src);
}

/** Test: pixel size of an image (k = 0 width, 1 height). */
export function imageSize(id: number, k: number): number {
  return k === 0 ? getNativeHost().imageWidth(id) : getNativeHost().imageHeight(id);
}

/** Test: k-th pixel of an image (premultiplied RGBA8, 0xAABBGGRR; -1 once handed to the compositor). */
export function imagePixel(id: number, k: number): number {
  return getNativeHost().imagePixelAt(id, k);
}
