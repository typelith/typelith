// DecompressionStream takes one stream of compressed data. What follows it is an error, which comes after the output.
async function pack(format: CompressionFormat, text: string): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream(format))).arrayBuffer());
}
async function unpack(format: CompressionFormat, chunks: Uint8Array[]): Promise<string> {
  const stream = new DecompressionStream(format);
  const writer = stream.writable.getWriter();
  for (const chunk of chunks) writer.write(chunk).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  let got = "";
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) return "done " + got;
      got += new TextDecoder().decode(r.value);
    }
  } catch (e) {
    return (e as Error).name + " after " + JSON.stringify(got);
  }
}
const join = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};
for (const format of ["deflate", "deflate-raw", "gzip"] as const) {
  const packed = await pack(format, "expected output");
  console.log(format, await unpack(format, [packed]));
  console.log(format, "zero byte:", await unpack(format, [join(packed, new Uint8Array(1))]));
  console.log(format, "zero byte in a chunk of its own:", await unpack(format, [packed, new Uint8Array(1)]));
  console.log(format, "twice:", await unpack(format, [join(packed, packed)]));
  console.log(format, "cut:", (await unpack(format, [packed.subarray(0, packed.length - 1)])).startsWith("TypeError"));
}
