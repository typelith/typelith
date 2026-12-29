// File write / read / append / readdir / unlink round trip under out/tmp/io-roundtrip/.
import * as fs from "lith:fs";
const dir = "out/tmp/io-roundtrip";
async function main(): Promise<void> {
  await fs.writeFile(`${dir}/a.txt`, "hello\n");
  console.log(JSON.stringify(await fs.readFile(`${dir}/a.txt`, "utf8")));
  await fs.appendFile(`${dir}/a.txt`, "world ✓ é\n");
  const text = await fs.readFile(`${dir}/a.txt`, "utf8");
  console.log(text.split("\n").length, text.length, text.trim());
  await fs.writeFile(`${dir}/b.txt`, "");
  await fs.appendFile(`${dir}/c.txt`, "created by append");
  console.log((await fs.readdir(dir)).sort().join(","));
  console.log(JSON.stringify(await fs.readFile(`${dir}/b.txt`, "utf8")), await fs.readFile(`${dir}/c.txt`, "utf8"));
  await fs.writeFile(`${dir}/a.txt`, "overwritten");
  console.log(await fs.readFile(`${dir}/a.txt`, "utf8"));
  for (const f of await fs.readdir(dir)) await fs.unlink(`${dir}/${f}`);
  console.log("after unlink", (await fs.readdir(dir)).length);
}
main();
