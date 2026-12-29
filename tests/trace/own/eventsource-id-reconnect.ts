// EventSource last event ID buffer across a dropped connection (WHATWG HTML 9.2.6): an `id:` line that never reached its
// blank line is not committed. Connection 1 commits id 5, then sends `id: 7` with no blank line and drops. The reconnect
// must send Last-Event-ID 5, and the first event of connection 2 (which has no `id:` field) must carry lastEventId "5".
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";

const enc = new TextEncoder();
let connections = 0;

function handler(req: Request): Response {
  connections++;
  const n = connections;
  console.log("connection", n, "last-event-id", JSON.stringify(req.headers.get("last-event-id")));
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(enc.encode(n === 1 ? "retry: 10\nid: 5\ndata: a\n\nid: 7\n" : "data: b\n\n"));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const es = new EventSource("http://127.0.0.1:" + server.port + "/");
  await new Promise<void>((resolve) => {
    es.onmessage = (e: MessageEvent): void => {
      console.log("message", JSON.stringify(e.data), JSON.stringify(e.lastEventId));
      if (e.data === "b") resolve();
    };
  });
  es.close();
  await server.close();
  await server.finished;
}
main();
