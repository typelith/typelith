// Failed file operations reject with Node's error message.
import { readFile, readdir, unlink, writeFile } from "lith:fs";
const dir = "out/tmp/io-errors";
async function main(): Promise<void> {
  try {
    await readFile(`${dir}/missing.txt`);
  } catch (e) {
    console.log((e as Error).message);
    console.log(e instanceof Error);
  }
  await unlink(`${dir}/nope.txt`).catch((e: unknown) => console.log((e as Error).message));
  await readdir(`${dir}/no-such-dir`).catch((e: unknown) => console.log((e as Error).message));
  await writeFile(`${dir}/no-such-dir/x.txt`, "x").catch((e: unknown) => console.log((e as Error).message));
  console.log("done");
}
main();
