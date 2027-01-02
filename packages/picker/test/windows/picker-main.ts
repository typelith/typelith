// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// exercises real COM IFileOpenDialog (openFiles + cancel + openDirectory) and IFileSaveDialog (saveFile)
// automated via Windows UI Automation in the interactive desktop session.
import { openFiles, openDirectory, saveFile, PlatformError } from "@lapisui/picker";
import { argv } from "lith:process";

const [cmd, suggested] = argv.slice(2);
try {
  if (cmd === "open") {
    const sel = await openFiles({ types: [{ description: "Text files", accept: { "text/plain": [".txt"] } }] });
    if (sel === null) {
      console.log("cancelled");
    } else {
      console.log("count " + String(sel.files.length));
      for (const f of sel.files) {
        const bytes = await f.readBytes(65536);
        console.log("file " + f.name + " " + f.mimeType + " " + new TextDecoder().decode(bytes));
        const file = await f.asFile();
        if (!file) throw new Error("missing picked file");
        console.log("range " + file.name + " " + await file.slice(-10).text());
        await new Blob(["changed by lith"]).stream().pipeTo(await f.createWritable());
        console.log("edited " + String(f.size) + " " + new TextDecoder().decode(await f.readBytes(65536)));
      }
      await sel.close();
    }
  } else if (cmd === "save") {
    const saved = await saveFile({ suggestedName: suggested ?? "out.txt" });
    if (saved === null) {
      console.log("cancelled");
    } else {
      const w = saved.writable.getWriter();
      await w.write(new TextEncoder().encode("saved-by-lith-picker"));
      await w.close();
      await saved.close();
      console.log("saved " + saved.name);
    }
  } else if (cmd === "dir") {
    const d = await openDirectory();
    if (d === null) {
      console.log("cancelled");
    } else {
      const names: string[] = [];
      for await (const e of d.entries()) names.push(e.kind + ":" + e.name);
      names.sort();
      console.log("dir " + names.join(","));
      await d.close();
    }
  }
} catch (e) {
  console.log("fatal " + (e instanceof PlatformError ? e.code + " " + String(e.cause) : String(e)));
}
