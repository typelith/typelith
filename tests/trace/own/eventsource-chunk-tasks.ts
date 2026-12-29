// EventSource, several events in ONE network chunk (WHATWG HTML 9.2: every event is dispatched by its own queued task):
// a microtask queued by the listener of event "a" runs before the listener of event "b", and close() called in the listener
// of "a" keeps "b" (same chunk) from being dispatched. Part 1 keeps the order of microtask and next event; part 2 closes.
// @deviation: R11 — Node's undici EventSource dispatches every event of a chunk synchronously inside one parse loop; the spec (and lith) queue one task per event.
// Node 26.12.1 (undici) prints "listener a | listener b | listener c | microtask after a | ..." and still delivers
// b and c after close() in the listener of a (seen ["a","b","c"]); the WHATWG task model gives "listener a | microtask after a |
// listener b | ..." and seen ["a"]. The spec is the truth: .dev.expected is lith's output, .expected is Node's.
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";

const enc = new TextEncoder();

function handler(req: Request): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(enc.encode("data: a\n\ndata: b\n\ndata: c\n\n"));
      // keep the stream open so only close() ends it
    },
  });
  void req;
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const base = "http://127.0.0.1:" + server.port + "/";

  const order: string[] = [];
  await new Promise<void>((resolve) => {
    const es = new EventSource(base);
    es.onmessage = (e: MessageEvent): void => {
      const d = String(e.data);
      order.push("listener " + d);
      queueMicrotask(() => order.push("microtask after " + d));
      if (d === "c") { es.close(); resolve(); }
    };
  });
  console.log(order.join(" | "));

  const seen: string[] = [];
  const es2 = new EventSource(base);
  es2.onmessage = (e: MessageEvent): void => {
    seen.push(String(e.data));
    es2.close();
    console.log("closed in listener, readyState", es2.readyState);
  };
  await new Promise<void>((resolve) => setTimeout(resolve, 300));
  console.log("seen after close", JSON.stringify(seen));

  await server.close();
  await server.finished;
}
main();
