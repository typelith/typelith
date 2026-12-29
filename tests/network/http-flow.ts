import { argv } from "lith:process";

async function main(): Promise<void> {
  const base = argv[2]!;
  let pulls = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(c): void {
      if (pulls === 512) c.close();
      else { pulls++; c.enqueue(new Uint8Array(65536).fill(65)); }
    },
  });
  const upload = fetch(base + "/upload", { method: "POST", body: source, duplex: "half" });
  // The peer has received data but has not resumed reading the upload.
  await (await fetch(base + "/blocked")).text();
  console.log("bounded", pulls > 0 && pulls < 512);
  await (await fetch(base + "/resume")).text();
  const response = await upload;
  console.log("upload", await response.text(), pulls);

  const bytes = await fetch(base + "/small");
  const header = bytes.headers.get("x-raw")!;
  console.log("bytes", header.charCodeAt(0), header.charCodeAt(1));
  const reader = bytes.body!.getReader({ mode: "byob" });
  const one = await reader.read(new Uint8Array(8));
  console.log("byob", one.value!.length, one.value![0]);
  console.log("end", (await reader.read(new Uint8Array(1))).done);

  try {
    const cut = await fetch(base + "/cut");
    await cut.bytes();
    console.log("unexpected EOF");
  } catch (e) {
    console.log("half-close", (e as Error).name);
  }
  const once = new ReadableStream<Uint8Array>({
    start(c): void { c.enqueue(new Uint8Array(1)); c.close(); },
  });
  try {
    await fetch(base + "/redirect", { method: "POST", body: once, duplex: "half" });
    console.log("unexpected replay");
  } catch (e) {
    console.log("replay", (e as Error).name);
  }
}
main();
