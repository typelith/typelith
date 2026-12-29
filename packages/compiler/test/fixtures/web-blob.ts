import { FsFile, file, writeFileSync } from "lith:fs";
import { serve } from "lith:http";

async function web(): Promise<void> {
  const input = new Uint8Array([48, 65, 66, 49]);
  const blob = new Blob([input.subarray(1, 3), "中"], { type: "TEXT/PLAIN" });
  input.fill(0);
  const output = await blob.bytes();
  output.fill(0);
  console.log(blob.size, blob.type, await blob.text(), await blob.slice(-3).text());
  console.log(blob.slice(4, 1).size, new Blob([], { type: "x\n" }).type === "");
  const upload = new File(["first", blob], "notes", { lastModified: 123 });
  console.log(new File([], "fraction", { lastModified: -123.75 }).lastModified,
    new File([], "invalid", { lastModified: NaN }).lastModified);
  console.log(upload.name, upload.lastModified, upload instanceof Blob, await upload.slice(4, 7).text());
  const response = new Response(blob);
  const clone = response.clone();
  console.log(response.headers.get("content-type"), await response.text(), response.bodyUsed);
  console.log((await clone.blob()).type, clone.bodyUsed);
  try { await response.bytes(); } catch (e) { console.log(e instanceof TypeError); }

  const data = new FormData();
  data.append("a", "one");
  data.append("upload", upload);
  data.append("a", "two");
  console.log(data.getAll("a").join(","), data.get("upload") === upload);
  data.set("a", "three");
  data.set("copy", blob, "copy.txt");
  data.delete("upload");
  const copy = data.get("copy");
  if (copy instanceof File) console.log(copy.name, copy.type, await copy.text());
  for (const key of data.keys()) console.log(key);
  const request = new Request("https://example.org/", { method: "POST", body: data });
  data.delete("copy");
  const form = await request.text();
  console.log(request.headers.get("content-type")!.startsWith("multipart/form-data; boundary="),
    form.includes('name="a"\r\n\r\nthree'), form.includes('filename="copy.txt"'), form.includes("AB中"));
}

async function disk(): Promise<void> {
  // Opening or stating at construction, Response initialization or slice
  // creation would fail because the file does not exist yet.
  const source = file("late.txt", { type: "text/plain" });
  const response = new Response(source.slice(-4).slice(1, 3));
  writeFileSync("late.txt", "0123456789");
  console.log(source.name, source instanceof File, source instanceof Blob, await response.text());
  // A hole larger than a Uint8Array. Reading the whole file would be invalid.
  const sparse = file("sparse.bin");
  const tail = sparse.slice(4294967303, 4294967307);
  console.log(tail.size, await tail.text());
  const missing = new Response(file("absent"));
  try { await missing.text(); } catch (e) { console.log((e as Error).message.includes("ENOENT")); }
}

// The ordinary Response read must hit the trap. A server must deliver the same
// backing file to its client without materializing either JS representation.
class TransportOnly extends FsFile {
  override stream(): ReadableStream<Uint8Array> { throw new Error("JS stream"); }
  override async bytes(): Promise<Uint8Array> { throw new Error("JS bytes"); }
}

async function transfer(): Promise<void> {
  const source = new TransportOnly("late.txt");
  try { await new Response(source).text(); } catch (e) { console.log((e as Error).message); }
  const server = await serve({ port: 0 }, (request: Request): Response => {
    if (request.method === "POST") return new Response(request.body);
    if (request.url.endsWith("/slice")) return new Response(file("sparse.bin").slice(-5, -1));
    return new Response(source);
  });
  try {
    const url = "http://127.0.0.1:" + server.port;
    const full = await fetch(url);
    console.log(full.headers.get("content-length"), await full.text());
    const range = await fetch(url + "/slice");
    console.log(range.headers.get("content-length"), await range.text());
    const echo = await fetch(url, { method: "POST", body: source });
    console.log(await echo.text());
  } finally {
    await server.close();
  }
}

async function main(): Promise<void> {
  await web();
  await disk();
  await transfer();
}
main();
