// @lapisui/picker on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release, and runs one step per
// invocation against the real xdg-desktop-portal with the GTK file chooser backend; the test drives the dialog with xdotool).
import { PlatformError, exportFile, openDirectory, openFile, openFiles, pickMedia, saveFile } from "@lapisui/picker";
import * as process from "lith:process";

const step = process.argv[2] ?? "";
const decoder = new TextDecoder();

async function code(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "no error"; } catch (e) { return e instanceof PlatformError ? e.code : "other"; }
}

async function main(): Promise<void> {
  switch (step) {
    case "open": {
      await using f = await openFile({ types: [{ description: "Text", accept: { "text/plain": [".txt"] } }] });
      console.log("count", f === null ? 0 : 1);
      if (f !== null) {
        console.log("file", f.name, f.mimeType, f.size, f.replay);
        console.log("bytes", decoder.decode(await f.readBytes(1024)));
        console.log("too large", await code(() => f.readBytes(2)));
        console.log("stream", decoder.decode(await new Response(await f.openStream()).arrayBuffer()));
        const blob = await f.asFile();
        console.log("asFile", blob === null ? "null" : await blob.text());
      }
      break;
    }
    case "edit": {
      await using f = await openFile();
      if (f === null) { console.log("no file"); break; }
      await new Blob(["changed: ", await f.readBytes(1024)]).stream().pipeTo(await f.createWritable());
      console.log("saved", f.size, decoder.decode(await f.readBytes(1024)));
      break;
    }
    case "multiple": {
      await using chosen = await openFiles();
      if (chosen === null) { console.log("count 0"); break; }
      console.log("count", chosen.files.length, chosen.files.map(f => f.name).sort().join(","));
      break;
    }
    case "cancel": {
      console.log("cancelled file", String(await openFile()));
      console.log("cancelled files", String(await openFiles()));
      console.log("cancelled directory", String(await openDirectory()));
      console.log("cancelled save", String(await saveFile({ suggestedName: "x.txt" })));
      console.log("cancelled export", String(await exportFile(new Blob(["x"]), { suggestedName: "x.txt" })));
      break;
    }
    case "directory": {
      const dir = await openDirectory();
      if (dir === null) { console.log("no directory"); break; }
      const names: string[] = [];
      for await (const entry of dir.entries()) names.push(`${entry.kind}:${entry.name}`);
      console.log("entries", names.sort().join(","));
      for await (const entry of dir.entries()) {
        if (entry.kind === "file") { await using f = await dir.openFile(entry.id); console.log("read", f.name, decoder.decode(await f.readBytes(64))); break; }
      }
      await dir.close();
      break;
    }
    case "save": {
      const saved = await saveFile({ suggestedName: "saved.txt" });
      if (saved === null) { console.log("no file"); break; }
      console.log("name", saved.name);
      const w = saved.writable.getWriter();
      await w.write(new TextEncoder().encode("written by lith"));
      await w.close();
      await saved.close();
      console.log("committed");
      break;
    }
    case "rollback": {
      const saved = await saveFile({ suggestedName: "rolled.txt" });
      if (saved === null) { console.log("no file"); break; }
      const w = saved.writable.getWriter();
      await w.write(new TextEncoder().encode("never committed"));
      w.releaseLock();
      await saved.close();
      console.log("rolled back");
      break;
    }
    case "export": {
      console.log("export", await exportFile(new Blob(["exported blob"]), { suggestedName: "exported.txt" }));
      break;
    }
    case "media": {
      await using chosen = await pickMedia({ mediaTypes: ["image"], maxItems: 2 });
      console.log("media", chosen === null ? "null" : chosen.files.map(f => `${f.name}:${f.mimeType}`).join(","));
      break;
    }
    case "options":
      console.log("bad media", await code(() => pickMedia({ maxItems: 0 })));
      break;
    case "absent":
      console.log("no portal", await code(() => openFiles()));
      break;
  }
}

await main();
