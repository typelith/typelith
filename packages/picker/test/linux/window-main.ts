import { Window, View } from "@lapisui/core";
import { openFiles, saveFile } from "@lapisui/picker";
import { argv } from "lith:process";
import { existsSync } from "lith:fs";

async function pick(): Promise<void> {
  if (argv[2] === "save") console.log("null", await saveFile() === null);
  else {
    await using selection = await openFiles();
    console.log("null", selection === null);
  }
}

if (argv[2] === "headless") await pick();
else {
  const win = Window.open(() => View({}), { width: 320, height: 240 });
  await win.opened;
  const pending = pick();
  while (!existsSync(argv[3]!)) await new Promise<void>(resolve => setTimeout(resolve, 10));
  win.close();
  await win.closed;
  console.log("closed");
  await pending;
}
