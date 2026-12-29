import { readStream, writeFileSync } from "lith:fs";

async function main(): Promise<void> {
  const path = "out/tmp/streams-native-byob/data";
  writeFileSync(path, new Uint8Array([1, 2, 3]));
  const reader = readStream(path).getReader({ mode: "byob" });
  const buf = new ArrayBuffer(12);
  const first = await reader.read(new Uint16Array(buf, 4, 1));
  console.log("window", buf.byteLength, first.value!.buffer.byteLength, first.value!.byteOffset, first.value![0]);
  const closed = reader.closed.catch((e: unknown) => (e as Error).name);
  try { await reader.read(new Uint16Array(2)); } catch (e) { console.log("odd", (e as Error).name); }
  console.log("closed", await closed);
  const partial = readStream(path).getReader({ mode: "byob" });
  const end = await partial.read(new Uint8Array(8), { min: 4 });
  console.log("end", end.done, end.value!.length, end.value![2]);
}
main();
