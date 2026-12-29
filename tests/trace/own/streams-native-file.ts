// Native file source and sink, against Node's fs streams. Uses out/tmp/.
import { readStream, writeStream, readFile } from "lith:fs";
import { stdout } from "lith:process";

const dir = "out/tmp/streams-native-file/";

function bytes(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 7 + seed) & 255;
  return out;
}

async function total(s: ReadableStream<Uint8Array>): Promise<number> {
  let n = 0, sum = 0;
  for await (const chunk of s) {
    n += chunk.length;
    for (let i = 0; i < chunk.length; i += 1000) sum = (sum + chunk[i]!) & 65535;
  }
  console.log("bytes", n, "sum", sum);
  return n;
}

async function main(): Promise<void> {
  // write, then read back in chunks
  const w = writeStream(dir + "a.bin").getWriter();
  await w.write(bytes(70000, 1));
  await w.write(bytes(3, 2));
  await w.write(new Uint8Array(0));
  await w.close();
  await total(readStream(dir + "a.bin"));

  // the chunk size is an upper bound, and chunks arrive in order
  const reader = readStream(dir + "a.bin", { chunkSize: 30000 }).getReader();
  const first = await reader.read();
  console.log(first.done, first.value!.length, first.value![1]);
  const second = await reader.read();
  console.log(second.done, second.value!.length, second.value![0]);
  await reader.cancel("enough");
  const after = await reader.read();
  console.log(after.done, after.value);

  // append
  const a = writeStream(dir + "t.txt").getWriter();
  await a.write(new TextEncoder().encode("héllo "));
  await a.close();
  const b = writeStream(dir + "t.txt", { append: true }).getWriter();
  await b.write(new TextEncoder().encode("wörld\n"));
  await b.close();
  console.log(await readFile(dir + "t.txt", "utf8"));

  // file -> transform -> text
  let text = "";
  const decoded = readStream(dir + "t.txt").pipeThrough(new TextDecoderStream());
  for await (const s of decoded) text += s;
  console.log(text.length, text);

  // file -> file with pipeTo
  await readStream(dir + "a.bin").pipeTo(writeStream(dir + "b.bin"));
  await total(readStream(dir + "b.bin"));

  // an abort stops the writer
  const c = writeStream(dir + "c.bin").getWriter();
  await c.write(bytes(10, 3));
  await c.abort("stop");
  console.log("aborted", c.desiredSize);

  // failures error the stream, with readFile's messages
  try {
    await readStream(dir + "missing").getReader().read();
  } catch (e) {
    console.log((e as Error).message);
  }
  const bad = writeStream(dir + "no/such/dir/x").getWriter();
  try {
    await bad.write(bytes(1, 1));
    await bad.close();
  } catch (e) {
    console.log((e as Error).message);
  }

  // an empty file; a directory
  const e = writeStream(dir + "empty").getWriter();
  await e.close();
  await total(readStream(dir + "empty"));
  try {
    await readStream(dir).getReader().read();
  } catch (err) {
    console.log((err as Error).message);
  }

  // chunks stay valid after the next read (each is its own buffer)
  const r2 = readStream(dir + "a.bin", { chunkSize: 1000 }).getReader();
  const c1 = (await r2.read()).value!;
  const c2 = (await r2.read()).value!;
  console.log(c1[5], c2[5], c1.byteOffset, c1.buffer.byteLength, c2.byteOffset);
  await r2.cancel();

  const unopened = readStream(dir + "a.bin").getReader();
  await unopened.cancel("before the first pull");
  console.log("cancelled", (await unopened.read()).done);

  // stdout: bytes as they are, in order with console.log
  console.log("before");
  const o = stdout().getWriter();
  await o.write(new TextEncoder().encode("raw "));
  await o.write(new TextEncoder().encode("bytes\n"));
  await o.write(new Uint8Array([88, 111, 107, 10, 88]).subarray(1, 4));
  await o.close();
  console.log("after");
}
main();
