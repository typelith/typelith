function source(chunk: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ start(c): void { c.enqueue(chunk); c.close(); } });
}
async function main(): Promise<void> {
  const packed = await new Response(source(new TextEncoder().encode("abc")).pipeThrough(new CompressionStream("gzip"))).bytes();
  console.log(await new Response(source(packed).pipeThrough(new DecompressionStream("gzip"))).text());
}
main();
