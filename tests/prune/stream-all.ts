// A widened constructor argument must retain all codecs, including the ones
// absent from stream-one. Compare the decompressed bytes across implementations.
async function roundTrip(format: CompressionFormat, C: typeof CompressionStream): Promise<void> {
  const encoder = new C(format);
  const decoder = new DecompressionStream(format);
  if (!(encoder instanceof CompressionStream)) throw new Error("wrong compression class");
  const text = new Response(encoder.readable.pipeThrough(decoder)).text();
  const writer = encoder.writable.getWriter();
  await writer.write(new TextEncoder().encode("abc"));
  await writer.close();
  console.log(format, await text);
}

async function main(): Promise<void> {
  await roundTrip("gzip", CompressionStream);
  await roundTrip("deflate", CompressionStream);
  await roundTrip("deflate-raw", CompressionStream);
  await roundTrip("brotli", CompressionStream);
  await roundTrip("zstd", CompressionStream);
}
main();
