// Bytes through lith:fs: readFile (the array's storage is the owned block the host read the file into), writeFile /
// appendFile of a Uint8Array and of a view with an offset, large and empty files, and blocks staying valid across GCs.
import * as fs from "lith:fs";
const dir = "out/tmp/io-bytes";
function sum(b: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < b.length; i++) s = (s * 31 + b[i]!) % 1000003;
  return s;
}
async function main(): Promise<void> {
  const data = new Uint8Array(300000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) & 255;
  await fs.writeFile(`${dir}/big.bin`, data);
  const back = await fs.readFile(`${dir}/big.bin`);
  console.log(back.length, sum(back) === sum(data), back.byteOffset, back.buffer.byteLength);

  // A view with an offset writes just its bytes; append adds to the end.
  await fs.writeFile(`${dir}/part.bin`, data.subarray(10, 20));
  await fs.appendFile(`${dir}/part.bin`, new Uint8Array([1, 2, 3]));
  console.log(Array.from(await fs.readFile(`${dir}/part.bin`)).join(","));

  // Text and bytes see the same file; invalid UTF-8 decodes to U+FFFD; a BOM stays.
  await fs.writeFile(`${dir}/t.txt`, new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0xff, 0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80]));
  const text = await fs.readFile(`${dir}/t.txt`, "utf8");
  console.log(text.length, text.charCodeAt(0), text.charCodeAt(2), text.slice(3));
  await fs.writeFile(`${dir}/s.txt`, "héllo ✓ \u{1F600}");
  console.log(Array.from(await fs.readFile(`${dir}/s.txt`)).length, await fs.readFile(`${dir}/s.txt`, "utf8"));

  // Empty files.
  await fs.writeFile(`${dir}/e.bin`, new Uint8Array(0));
  console.log((await fs.readFile(`${dir}/e.bin`)).length, JSON.stringify(await fs.readFile(`${dir}/e.bin`, "utf8")));

  // The array is an ordinary writable one, and survives many other reads (dropped blocks get reused).
  const kept = await fs.readFile(`${dir}/part.bin`);
  kept[0] = 200;
  for (let i = 0; i < 2000; i++) {
    const b = await fs.readFile(`${dir}/big.bin`);
    if (b[1] !== 7) console.log("bad", i, b[1]);
  }
  console.log(kept[0], kept[1], kept.length, new DataView(kept.buffer).getUint16(0, true));

  // Errors read the same as readFile's.
  try { await fs.readFile(`${dir}/missing.bin`); } catch (e) { console.log((e as Error).message); }
  try { await fs.readFile(dir); } catch (e) { console.log((e as Error).message); }
  try { await fs.writeFile(`${dir}/no/such/x`, data); } catch (e) { console.log((e as Error).message); }

  // Two writes in flight keep independent windows over one backing buffer.
  const shared = new Uint8Array([0, 9, 8, 0]);
  await Promise.all([
    fs.writeFile(`${dir}/left.bin`, shared.subarray(1, 3)),
    fs.writeFile(`${dir}/right.bin`, shared.subarray(2, 4)),
  ]);
  console.log("windows", (await fs.readFile(`${dir}/left.bin`)).join(","), (await fs.readFile(`${dir}/right.bin`)).join(","));
  for (const f of await fs.readdir(dir)) await fs.unlink(`${dir}/${f}`);
}
main();
