// The real bindings, without creating a panel, and the paths a successful panel hands to the picker.
import { pickMedia, PlatformError, type FileType } from "@lapisui/picker";
import { choose, withContentTypes } from "../../src/host/macos.js";
import { localPath, posixPicker } from "../../src/host/posix-picker.js";
import { argv } from "lith:process";
import { readFileSync, readdirSync } from "lith:fs";
import { pathToFileURL } from "lith:path";

const dir = argv[2]!;
const path = (name: string) => dir + "/" + name;
const picks = (...paths: string[]) => posixPicker(async () => paths);
const ids = (accept: FileType["accept"]) => withContentTypes([{ accept }], async types => types.map(t => t.identifier).join(","));

async function code(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "no error"; }
  catch (e) { return e instanceof PlatformError ? e.code : e instanceof Error ? e.name : "other"; }
}

async function main(): Promise<void> {
  const aborted = new AbortController();
  aborted.abort();
  const cancelled = posixPicker(request => choose(request, aborted.signal));
  console.log("cancel", await cancelled.openFile() === null, await cancelled.openFiles() === null, await cancelled.pickMedia() === null,
    await cancelled.openDirectory() === null, await cancelled.saveFile() === null, await cancelled.exportFile(new Blob(["unused"])) === null);
  console.log("options", await code(() => pickMedia({ maxItems: 0 })), await code(() => pickMedia({ mediaTypes: [] })),
    await code(() => pickMedia({ maxItems: 1.5 })));
  console.log("wildcards", await ids({ "image/*": [], "video/*": [], "audio/*": [], "text/*": [] }));
  console.log("tags", await ids({ "image/png": [".png", "*.jpg"] }), await ids({ "application/x-no-such-picker-type": ["txt"] }),
    await ids({ "image/png": [], "application/x-no-such-picker-type": [] }) === "");
  const doc = localPath(pathToFileURL(path("100% #.txt")).href);
  const music = path("a.MP3");
  await using selection = await picks(doc, music).openFiles();
  if (selection === null) throw new Error("missing selection");
  const f = selection.files[0]!;
  console.log("files", selection.files.length, f.name, f.mimeType, f.size, f.replay, new TextDecoder().decode(await f.readBytes(3)),
    await new Response(await f.openStream()).text(), await (await f.asFile())?.text());
  console.log("read", await code(() => f.readBytes(2)), await code(() => f.readBytes(-1)),
    await code(() => f.openStream({ signal: aborted.signal })), await code(() => f.readBytes(3, { signal: aborted.signal })));
  const life = new AbortController();
  const stream = await f.openStream({ signal: life.signal });
  life.abort();
  console.log("interrupted", await code(() => new Response(stream).text()));
  await selection.close();
  await selection.close();
  console.log("closed", await code(() => f.asFile()), await code(() => f.createWritable()));
  console.log("bad", await code(() => picks(doc, music).openFile()), await code(() => picks(doc, dir).openFiles()),
    await code(() => picks(doc).openDirectory()), await code(() => picks(dir).saveFile()));
  await using audio = await picks(music).pickMedia({ mediaTypes: ["audio"] });
  if (audio === null) throw new Error("missing media");
  console.log("media", audio.files[0]!.mimeType, await code(() => picks(music).pickMedia()),
    await code(() => picks(music, music, path("missing")).pickMedia({ mediaTypes: ["audio"], maxItems: 2 })));

  const folder = picks(path("Folder"));
  const read = await folder.openDirectory();
  if (read === null) throw new Error("missing directory");
  const names: string[] = [];
  for await (const e of read.entries()) {
    names.push(e.name);
    if (e.name === "link") {
      await using file = await read.openFile(e.id);
      console.log("readonly", await code(() => file.createWritable()), await code(() => read.openDirectory(e.id)));
    }
  }
  console.log("entries", names.sort().join(","), await code(() => read.openFile("unknown")));
  await read.close();
  await read.close();
  console.log("directory closed", await code(() => read.openFile("unknown")));

  const edit = await folder.openDirectory({ mode: "readwrite" });
  if (edit === null) throw new Error("missing writable directory");
  for await (const e of edit.entries()) {
    if (e.name !== "sub") continue;
    await using sub = await edit.openDirectory(e.id);
    for await (const item of sub.entries()) {
      await using file = await sub.openFile(item.id);
      const w = (await file.createWritable()).getWriter();
      await w.write(new TextEncoder().encode("edited"));
      console.log("pending", file.name, readFileSync(path("Folder/text"), "utf8"));
      await w.close();
      console.log("committed", file.size, new TextDecoder().decode(await file.readBytes(6)));
    }
  }
  await edit.close();

  const direct = await picks(path("Folder/draft\\name")).saveFile();
  if (direct === null) throw new Error("missing save");
  const streamWriter = direct.writable.getWriter();
  await streamWriter.write(new TextEncoder().encode("direct"));
  const parts = readdirSync(path("Folder")).filter(name => name.endsWith(".part"));
  console.log("beside", parts.length, parts[0]?.startsWith(".lapis-"));
  await streamWriter.close();
  await direct.close();
  await direct.close();

  const saved = await picks(path("staged")).saveFile();
  if (saved === null) throw new Error("missing save");
  const writer = saved.writable.getWriter();
  await writer.write(new Uint8Array([1]));
  await writer.abort();
  await saved.close();
  await saved.close();
  console.log("save", saved.name, await picks(path("export")).exportFile(new Blob(["exported"])));
}
await main();
