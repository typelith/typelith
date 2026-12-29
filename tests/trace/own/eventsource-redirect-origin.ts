// EventSource across a 302: MessageEvent.origin is the serialized origin of the final response URL (WHATWG HTML §9.2.6),
// not of the URL the EventSource was constructed with.
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";

const enc = new TextEncoder();

function final(_req: Request): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(enc.encode("data: from final\n\n"));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

async function main(): Promise<void> {
  const target = await serve({ port: 0 }, final);
  const targetBase = "http://127.0.0.1:" + target.port;
  const front = await serve({ port: 0 }, (_req: Request): Response =>
    new Response(null, { status: 302, headers: { location: targetBase + "/stream" } }));
  const frontBase = "http://127.0.0.1:" + front.port;
  await new Promise<void>((resolve) => {
    const es = new EventSource(frontBase + "/start");
    es.onmessage = (e: MessageEvent): void => {
      console.log("message", JSON.stringify(e.data), e.origin === targetBase, e.origin === frontBase);
      es.close();
      resolve();
    };
    es.onerror = (): void => console.log("unexpected error", es.readyState);
  });
  await front.close();
  await front.finished;
  await target.close();
  await target.finished;
}
main();
