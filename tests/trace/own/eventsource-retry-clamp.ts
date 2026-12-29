// EventSource `retry:` field above the setTimeout 32-bit signed limit (2147483647 ms): the reconnection time must not
// overflow into a 1 ms timer (a reconnect storm). The server answers every request with `retry: 999999999999` and ends the
// stream; over a fixed window the client must reconnect only the first time (the clamped delay is about 24 days).
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";

const enc = new TextEncoder();
let connections = 0;

function handler(_req: Request): Response {
  connections++;
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(enc.encode("retry: 999999999999\ndata: hello\n\n"));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const es = new EventSource("http://127.0.0.1:" + server.port + "/");
  es.onmessage = (e: MessageEvent): void => console.log("message", JSON.stringify(e.data));
  await new Promise<void>((resolve) => setTimeout(resolve, 500));
  // a storm would make hundreds of connections in 500 ms; the clamped delay allows exactly the first one
  console.log("connections in 500ms", connections, es.readyState === EventSource.CONNECTING);
  es.close();
  await server.close();
  await server.finished;
}
main();
