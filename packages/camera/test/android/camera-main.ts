// E2E program for @lapisui/camera (CameraX-free Camera2 open + still JPEG capture).
import { open, getPermission, type CameraSession } from "@lapisui/camera";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

// Size of the picture as a viewer shows it: the frame header's, with EXIF orientations 5–8 turning it on its side.
function shown(jpeg: Uint8Array): { width: number; height: number } {
  const v = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  let turned = false;
  for (let at = 2; at + 9 < jpeg.byteLength; at += 2 + v.getUint16(at + 2)) {
    const marker = v.getUint8(at + 1);
    if (marker === 0xe1 && v.getUint32(at + 4) === 0x45786966) {
      const tiff = at + 10, little = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, little);
      for (let i = 0; i < v.getUint16(ifd, little); i++) {
        const entry = ifd + 2 + i * 12;
        if (v.getUint16(entry, little) === 0x0112) turned = v.getUint16(entry + 8, little) >= 5;
      }
    } else if (marker >= 0xc0 && marker <= 0xc2) {
      const height = v.getUint16(at + 5), width = v.getUint16(at + 7);
      return turned ? { width: height, height: width } : { width, height };
    }
  }
  return { width: 0, height: 0 };
}

async function main(): Promise<void> {
  logLine("before " + (await getPermission()));
  let session: CameraSession | undefined;
  for (let attempt = 1; session === undefined && attempt <= 2; attempt++) {
    try { session = await open({ facing: "environment" }); }
    catch (e) { logLine(`refused ${attempt} ${(e as { code?: string }).code ?? String(e)} ${await getPermission()}`); }
  }
  if (session === undefined) return;
  logLine("opened " + session.preview.kind);

  // Keep camera briefly open so test harness can assert active client in `dumpsys media.camera`
  await new Promise<void>(r => setTimeout(r, 1200));

  const photo = await session.capture();
  const bytes = await readAll(await photo.openStream());
  const isJpeg = bytes.byteLength > 100 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.byteLength - 2] === 0xff && bytes[bytes.byteLength - 1] === 0xd9;
  logLine("captured " + JSON.stringify({ name: photo.name, mime: photo.mimeType, size: bytes.byteLength, isJpeg, ...shown(bytes) }));

  await session.close();
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
