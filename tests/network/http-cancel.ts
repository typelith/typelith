import { serve } from "lith:http";

async function main(): Promise<void> {
  const controller = new AbortController();
  let cancelled = 0;
  const upload = new ReadableStream<Uint8Array>({
    start(c): void { c.enqueue(new Uint8Array([1])); },
    cancel(reason): void {
      if (reason === "stop") cancelled++;
    },
  });
  const server = await serve({ port: 0 }, async req => {
    const reader = req.body!.getReader();
    await reader.read();
    controller.abort("stop");
    console.log("cancel", cancelled);
    return new Response(null);
  });
  try {
    await fetch("http://127.0.0.1:" + server.port, { method: "POST", body: upload, duplex: "half", signal: controller.signal });
    console.log("unexpected success");
  } catch (e) {
    console.log("reason", e);
  }
  await server.close();
  console.log("done", cancelled, upload.locked);
}
main();
