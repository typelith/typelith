// A program (here a Worker) waits for the events of an open EventSource, but ends when all it does is wait to connect again.
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";
import { Worker } from "lith:worker";

const enc = new TextEncoder();
let connections = 0;
const server = await serve({ port: 0 }, () => {
  connections++;
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(enc.encode("retry: 60000\ndata: first\n\n"));
      setTimeout(() => {
        c.enqueue(enc.encode("data: late\n\n"));
        c.close();
      }, 300);
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
});
await new Promise<void>((done) => {
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: "http://127.0.0.1:" + server.port + "/" });
  w.on("message", (m: unknown) => console.log(m));
  w.on("exit", (code: unknown) => { console.log("exit", code); done(); });
});
console.log("connections", connections);
await server.close();
