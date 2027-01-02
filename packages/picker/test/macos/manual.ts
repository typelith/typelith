// Run lith run test/macos/manual.ts in this package for standalone panels, then add -- sheet for sheets on a Lapis window.
import { Window, View } from "@lapisui/core";
import { exportFile, openDirectory, openFiles, pickMedia, saveFile } from "@lapisui/picker";
import { argv } from "lith:process";

async function check(): Promise<void> {
  console.log("Select two text files. Other formats should be disabled.");
  await using files = await openFiles({ types: [{ accept: { "text/plain": [".txt"] } }] });
  if (files === null || files.files.length !== 2) throw new Error("expected two files");
  console.log("Select a folder.");
  const directory = await openDirectory();
  if (directory === null) throw new Error("expected a folder");
  await directory.close();
  console.log("Choose a new file with the suggested name draft.txt.");
  const save = await saveFile({ suggestedName: "draft.txt" });
  if (save === null) throw new Error("expected a save");
  try {
    if (save.name !== "draft.txt") throw new Error("wrong name");
    await new Blob(["draft"]).stream().pipeTo(save.writable);
  } finally { await save.close(); }
  console.log("Cancel the export.");
  if (await exportFile(new Blob(["test"])) !== null) throw new Error("expected cancellation");
  console.log("Choose an image, movie or audio file.");
  await using media = await pickMedia({ mediaTypes: ["image", "video", "audio"] });
  if (media === null || media.files.length !== 1) throw new Error("expected media");
}

const win = argv[2] === "sheet" ? Window.open(() => View({}), { width: 480, height: 320 }) : undefined;
try {
  await win?.opened;
  await check();
} finally {
  win?.close();
  await win?.closed;
}
