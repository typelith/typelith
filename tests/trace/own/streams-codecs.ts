// A chunk boundary inside a multi-byte code point. Compare the decoded bytes,
// since compressors can emit different but equivalent deflate streams.
async function roundTrip(format: CompressionFormat): Promise<void> {
  const encoder = new CompressionStream(format);
  const decoder = new DecompressionStream(format);
  const response = new Response(encoder.readable.pipeThrough(decoder));
  const result = response.text();
  const writer = encoder.writable.getWriter();
  const data = new TextEncoder().encode("abc中文");
  await writer.write(data.subarray(0, 4));
  await writer.write(data.subarray(4));
  await writer.close();
  console.log(format, await result);
}
// Input that does not decode errors the stream with a TypeError (Compression Streams), not a plain Error.
async function corrupt(format: CompressionFormat): Promise<void> {
  const decoder = new DecompressionStream(format);
  const reading = new Response(decoder.readable).arrayBuffer();
  const writer = decoder.writable.getWriter();
  writer.write(new Uint8Array([0, 1, 2])).catch(() => {});
  writer.close().catch(() => {});
  try {
    await reading;
    console.log(format, "accepted");
  } catch (e) {
    console.log(format, e instanceof TypeError);
  }
}
async function main(): Promise<void> {
  await roundTrip("gzip");
  await roundTrip("brotli");
  await roundTrip("deflate");
  await roundTrip("deflate-raw");
  await corrupt("gzip");
  await corrupt("brotli");
  await corrupt("deflate");
  await corrupt("deflate-raw");
}
main();
