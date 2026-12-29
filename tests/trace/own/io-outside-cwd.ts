// The fs of liblithio has no sandbox; the program uses the process's own permissions (like Node and any command line program): paths outside the current directory ("..") are written, read and deleted as usual.
//
import * as fs from "lith:fs";

async function main(): Promise<void> {
  const name = `../io-outside-cwd-${Date.now()}-${Math.floor(Math.random() * 1e9)}.txt`;
  await fs.writeFile(name, "outside\n");
  await fs.appendFile(name, "again\n");
  console.log(JSON.stringify(await fs.readFile(name, "utf8")));
  const here = await fs.readdir(".");
  console.log("listed parent", (await fs.readdir("..")).length > 0, here.length >= 0);
  await fs.unlink(name);
  try {
    await fs.readFile(name, "utf8");
    console.log("still there");
  } catch (e) {
    console.log("gone", (e as Error).message.startsWith("ENOENT: no such file or directory, open '../io-outside-cwd-"));
  }
}
main();
