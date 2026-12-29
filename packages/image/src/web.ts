import { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes";
import { ImageError } from "./error.js";
import type { ImageInfo } from "./probe.js";

/** Browsers decode the whole picture (4 bytes a pixel), so the limit is on its size. */
const MAX_PIXELS = 64 * 1024 * 1024;

export async function resize(bytes: Uint8Array, info: ImageInfo, maxSide: number, format: string, quality: number): Promise<{ width: number; height: number; data: Bytes }> {
  if (info.width * info.height > MAX_PIXELS) {
    throw new ImageError("ERR_IMAGE_SIZE", "an image of " + String(info.width) + " x " + String(info.height) + " pixels needs more memory than is allowed for one image");
  }
  const scale = Math.min(1, maxSide / Math.max(info.width, info.height));
  const width = Math.max(1, Math.round(info.width * scale)), height = Math.max(1, Math.round(info.height * scale));
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([ownBytes(bytes)], { type: info.mime }), { imageOrientation: "from-image", resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
  } catch (e) {
    throw new ImageError("ERR_IMAGE_DATA", "the image is damaged: " + (e instanceof Error ? e.message : String(e)));
  }
  const context = new OffscreenCanvas(width, height).getContext("2d")!;
  if (format === "jpeg") {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const type = "image/" + format;
  const blob = await context.canvas.convertToBlob({ type, quality: quality / 100 });
  // a browser that cannot write the type answers with a PNG
  if (blob.type !== type) throw new ImageError("ERR_IMAGE_TYPE", "this browser cannot write " + type + "; use jpeg or png");
  return { width, height, data: new Uint8Array(await blob.arrayBuffer()) };
}
