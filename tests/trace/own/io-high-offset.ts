// Blocks above 2 GiB in memory 0: buffers stay distinct, and
// reads, writes and scratch space work up there.
import * as fs from "lith:fs";
const dir = "out/tmp/io-high-offset";
const low = new ArrayBuffer(2147483647);
const b = new Uint8Array(1000);
const d = new Uint8Array(1000);
b[5] = 77;
d[5] = 88;
console.log(low.byteLength, b[5], d[5]);
async function main(): Promise<void> {
  const text = "héllo ".repeat(40000); // 3 bytes a unit of scratch: more than the resident block, so a turn block
  await fs.writeFile(`${dir}/t.txt`, text);
  console.log((await fs.readFile(`${dir}/t.txt`, "utf8")) === text);
  const bytes = await fs.readFile(`${dir}/t.txt`);
  console.log(bytes.length, bytes[0], bytes[1], bytes[bytes.length - 1]);
  await fs.writeFile(`${dir}/c.bin`, bytes.subarray(1, 3));
  console.log(Array.from(await fs.readFile(`${dir}/c.bin`)).join(","));
  for (const f of await fs.readdir(dir)) await fs.unlink(`${dir}/${f}`);
}
main();
