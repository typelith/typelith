import { readStream, writeFile } from "lith:fs";

async function main(): Promise<void> {
  const path = "out/tmp/loop-idle-channel/file";
  await writeFile(path, "unread");
  console.log("reader acquired", readStream(path).getReader() !== undefined);
}
main();
