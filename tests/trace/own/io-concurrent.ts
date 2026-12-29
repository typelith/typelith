// Concurrent file operations combined with Promise.all.
import * as fs from "lith:fs";
const dir = "out/tmp/io-concurrent";
async function main(): Promise<void> {
  const names = ["one", "two", "three", "four"];
  await Promise.all(names.map((n, i) => fs.writeFile(`${dir}/${n}.txt`, n.repeat(i + 1))));
  const contents = await Promise.all(names.map((n) => fs.readFile(`${dir}/${n}.txt`, "utf8")));
  console.log(contents.join("|"));
  const listing = (await fs.readdir(dir)).sort();
  console.log(listing.join(" "));
  const sizes = await Promise.all(listing.map(async (f) => (await fs.readFile(`${dir}/${f}`, "utf8")).length));
  console.log(sizes.join(","));
  await Promise.all(listing.map((f) => fs.unlink(`${dir}/${f}`)));
  console.log((await fs.readdir(dir)).length);
}
main();
