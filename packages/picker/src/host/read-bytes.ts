import { eachChunk, PlatformError, type Bytes } from "@lapisui/capability-types";

/** All bytes of `stream`. It is cancelled as soon as they are more than `maxBytes`: what a file held when it was picked is no promise. */
export async function readAtMost(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Bytes> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  await eachChunk(stream, chunk => {
    total += chunk.byteLength;
    if (total > maxBytes) throw new PlatformError("TOO_LARGE");
    chunks.push(chunk);
  });
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
  return out;
}
