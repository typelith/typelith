// serve when the client goes away: the request's signal aborts, and a streamed response body is cancelled with
// the signal's reason, also while the body is idle (nothing being written) and before the handler has responded.
import { serve } from "lith:http";

let streamCancelled = (line: string): void => {};
let pendingAborted = (line: string): void => {};
let received = (): void => {};

async function handler(request: Request): Promise<Response> {
  const path = request.url.slice(request.url.indexOf("/", 8));
  if (path === "/stream") {
    return new Response(new ReadableStream<Uint8Array>({
      start(c): void { c.enqueue(new Uint8Array([42])); },
      cancel(reason: unknown): void {
        streamCancelled(["stream cancelled", request.signal.aborted, reason !== undefined, reason === request.signal.reason, reason instanceof Error].join(" "));
      },
    }));
  }
  // no response until the client has gone
  return new Promise<Response>((resolve) => {
    let events = 0;
    request.signal.onabort = (): void => {
      events++;
      pendingAborted(["pending aborted", request.signal.aborted, events, request.signal.reason instanceof Error].join(" "));
      resolve(new Response("unused"));
    };
    console.log("pending started", request.signal.aborted);
    received();
  });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const base = "http://127.0.0.1:" + server.port;

  // a streamed response: the client reads one chunk and goes away while the body is idle
  const cancelled = new Promise<string>((resolve) => { streamCancelled = resolve; });
  const ac = new AbortController();
  const response = await fetch(base + "/stream", { signal: ac.signal });
  const reader = response.body!.getReader();
  const first = await reader.read();
  console.log("first chunk", first.done, first.value![0]);
  ac.abort("client gone");
  try {
    await reader.read();
    console.log("client read done");
  } catch (e) {
    console.log("client read failed", e);
  }
  console.log(await cancelled);

  // a request whose handler has not responded yet
  const aborted = new Promise<string>((resolve) => { pendingAborted = resolve; });
  const got = new Promise<void>((resolve) => { received = resolve; });
  const ac2 = new AbortController();
  const fetching = fetch(base + "/pending", { signal: ac2.signal });
  await got;
  ac2.abort("client gone");
  try {
    await fetching;
    console.log("client fetch done");
  } catch (e) {
    console.log("client fetch failed", e);
  }
  console.log(await aborted);

  await server.close();
  await server.finished;
  console.log("closed");
}
main();
