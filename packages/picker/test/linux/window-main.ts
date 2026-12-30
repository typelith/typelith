import { render, View } from "@lapisui/core";
import { openFiles, saveFile } from "@lapisui/picker";
import { argv } from "lith:process";
import { existsSync } from "lith:fs";

async function pick(): Promise<void> {
  if (argv[2] === "save") console.log("null", await saveFile() === null);
  else {
    await using selection = await openFiles();
    console.log("files", selection.files.length);
  }
}

if (argv[2] === "headless") await pick();
else {
  const app = render(() => View({}), { width: 320, height: 240 });
  await app.nextFrame();
  const pending = pick();
  while (!existsSync(argv[3]!)) await new Promise<void>(resolve => setTimeout(resolve, 10));
  app.close();
  await app.closed;
  console.log("closed");
  await pending;
}
